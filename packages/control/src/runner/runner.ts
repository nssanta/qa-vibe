/// <reference lib="dom" />

import { chromiumLaunchOptions } from "./browserLaunch.js";
import { executionProfile } from "./executionProfile.js";
import { resolveRunCustomScenarios } from "./customScenarioSnapshot.js";

import { spawn, type ChildProcess } from "node:child_process";
import { ObjectId } from "mongodb";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { resolveTestPack } from "@qa/catalog";
import type { Store } from "../store/mongo.js";
import type {
  ExecutionContext,
  OverrideConfig,
  RunBrowserState,
  RunDoc,
  ImmutablePackRunSelection,
  RunTestAttachment,
  RunTestResult,
  RunTrigger,
  VaultRole,
} from "../store/types.js";
import type { LiveHub } from "../live/hub.js";
import { Vault } from "../vault/vault.js";
import {
  accountLockKey,
  browserStateEnv,
  makeRunnerId,
  pickClaimable,
  timeoutsEnv,
} from "./leases.js";
import { materializeSession } from "./sessionMaterialize.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
  getActiveProjectAndTarget,
  getActiveProjectDoc,
  snapshotTarget,
  targetRiskClass,
} from "../store/projects.js";
import { findBrowserProfileByName } from "../store/browserProfiles.js";
import { browserProfileToState, mergeBrowserState } from "./browserProfile.js";
import { log } from "../log.js";
import { runProjectScopeFilter } from "../analytics/prevRun.js";
import { assetIdsFromSteps, testAssetExists } from "../testAssets/library.js";
import { readVerifiedTestPackInventory } from "../testPacks/inventory.js";
import {
  packSelectionStages,
  parseImmutablePackRunSelection,
  recommendedExcludedTestIds,
} from "./packSelection.js";

/** Активный (исполняемый прямо сейчас) прогон в пуле раннера. */
interface ActiveRun {
  /** _id прогона (строкой). */
  runId: string;
  /** Текущий child-процесс стадии (null между стадиями/до спавна). */
  child: ChildProcess | null;
  /** Флаг запрошенной остановки прогона (stop/shutdown). */
  stopping: boolean;
  /** Ключ лока аккаунта прогона (null — гость, лока нет). */
  lockKey: string | null;
}

/** Очищенный браузерный снимок для агента: без cookie, значений полей и HTML. */
export interface BrowserInspection {
  url: string;
  title: string;
  text: string;
  elements: Array<{
    tag: string;
    role?: string;
    name: string;
    type?: string;
    placeholder?: string;
  }>;
  consoleErrors: string[];
  networkFailures: string[];
  authenticated: boolean;
}

/**
 * Собирает pid'ы ВСЕГО дерева процессов (включая rootPid) по /proc — снимок ДО
 * отправки сигнала. Нужен потому, что playwright запускает браузер
 * (chrome-headless-shell) в СВОЕЙ сессии (setsid): браузер выходит из группы
 * процессов npx, поэтому kill по группе (`-pid`) его НЕ достаёт, а после гибели
 * npx браузер осиротел бы (reparent к init) и висел бы (реально наблюдалось).
 * Снимок ловит браузер, пока его предок ещё указывает на root. Linux-only —
 * наш раннер живёт в linux/docker; на не-linux вернём хотя бы сам root.
 *
 * @param rootPid Корневой pid (дочерний процесс стадии — обёртка npx).
 * @returns Список pid дерева (root + все потомки).
 */
function collectProcessTree(rootPid: number): number[] {
  const childrenOf = new Map<number, number[]>();
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return [rootPid];
  }
  for (const name of names) {
    const pid = Number(name);
    if (!Number.isInteger(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // Поля stat: pid (comm) state ppid …; comm в скобках и может содержать
      // пробелы/скобки — берём хвост после ПОСЛЕДНЕЙ ')'.
      const afterComm = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ppid = Number(afterComm[1]);
      const list = childrenOf.get(ppid);
      if (list) list.push(pid);
      else childrenOf.set(ppid, [pid]);
    } catch {
      // процесс исчез между readdir и read — пропускаем
    }
  }
  const tree: number[] = [];
  const seen = new Set<number>();
  const stack = [rootPid];
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    tree.push(p);
    for (const c of childrenOf.get(p) ?? []) stack.push(c);
  }
  return tree;
}

/**
 * Шлёт сигнал всему дереву процессов стадии: и по группе (`-rootPid`, для членов
 * группы npx), и адресно каждому pid снимка (ловит браузер, ушедший в свою
 * сессию). Так остановка не оставляет осиротевших playwright/браузеров. ESRCH
 * (процесс уже мёртв) — глотаем. Целится ТОЛЬКО в дерево стадии: control —
 * родитель (не потомок) и в другой группе, поэтому не задевается.
 *
 * @param rootPid Корневой pid стадии (для kill по группе).
 * @param treePids Снимок pid дерева (см. {@link collectProcessTree}).
 * @param signal Сигнал (SIGTERM — мягко, SIGKILL — добить).
 */
function signalProcessTree(
  rootPid: number,
  treePids: readonly number[],
  signal: NodeJS.Signals,
): void {
  try {
    process.kill(-rootPid, signal);
  } catch {
    /* группы нет/уже мертва */
  }
  for (const p of treePids) {
    try {
      process.kill(p, signal);
    } catch {
      /* уже завершён */
    }
  }
}

/**
 * Раннер прогонов: очередь в Mongo, спавн `npx playwright test`
 * child-process'ом, сбор JSON-результатов, ретенция.
 *
 * Параллельность: до `maxConcurrentRuns` прогонов одновременно (пул активных
 * прогонов, keyed по seq). Claim через findOneAndUpdate атомарен; повторный
 * запуск одного аккаунта (env+role+accountId) защищён in-process локом (см.
 * {@link accountLockKey}) — гостевые прогоны параллелятся свободно.
 *
 * Suite → аргументы Playwright: known-суиты мапятся на grep по тегам/каталогам;
 * произвольное значение трактуется как путь/grep-паттерн.
 */
export class Runner {
  /** Активные прогоны пула, keyed по seq. */
  private readonly active = new Map<number, ActiveRun>();
  /** Claim completion bridges the Mongo-running → local active-map window. */
  private readonly claiming = new Map<number, Promise<void>>();
  /** Идентификатор инстанса раннера (аренда прогонов). */
  private readonly runnerId = makeRunnerId();
  /** Максимум одновременных прогонов (>=1). */
  private readonly maxConcurrent: number;
  /** Ленивый фолбэк-vault (если opts.vault не прокинут); null — недоступен. */
  private vaultFallback: Vault | null | undefined;
  private loopTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly opts: {
      e2eDir: string;
      artifactsDir: string;
      /** Root of server-managed project test assets. */
      testAssetsDir?: string;
      retentionRuns: number;
      /** Путь к catalog.json (для резолва именованных суит). */
      catalogPath?: string;
      /** Repository root where trusted immutable pack inventories live. */
      testPackRoot?: string;
      /** Порт control-plane (прокидывается тестам как QA_CONTROL_URL). */
      controlPort?: number;
      /** Внутренний секрет (прокидывается тестам как QA_INTERNAL_SECRET). */
      internalSecret?: string;
      /** Реестр живых кадров (CDP screencast) — для завершения live-сессий. */
      hub?: LiveHub;
      /** Максимум одновременных прогонов; фолбэк — env QA_MAX_CONCURRENT_RUNS. */
      maxConcurrentRuns?: number;
      /** Vault для сессий/аккаунтов прогона; фолбэк — env QA_VAULT_KEY. */
      vault?: Vault;
      /**
       * Колбэк после записи финального статуса прогона (для вебхуков и т.п.).
       * Вызывается безопасно: ошибки колбэка логируются warn, прогон не валят.
       */
      onRunFinished?: (run: RunDoc) => void | Promise<void>;
    },
  ) {
    // maxConcurrent: opts приоритетнее env-фолбэка; минимум 1 (некорректные
    // значения нормализуем к 1, чтобы раннер всегда мог что-то исполнять).
    const raw =
      this.opts.maxConcurrentRuns ??
      Number(process.env.QA_MAX_CONCURRENT_RUNS ?? "1");
    this.maxConcurrent = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  }

  /** Resolve configured test packs to trusted executable local runtimes. */
  async validatePackRuntimes(
    refs: ReadonlyArray<{ id: string; version: string }>,
  ): Promise<{ ok: boolean; detail: string }> {
    let manifests;
    try {
      manifests = refs.map((ref) => resolveTestPack(ref));
    } catch (error) {
      return { ok: false, detail: String(error) };
    }
    const nonGeneric = manifests.filter((pack) => pack.id !== "generic-web");
    if (nonGeneric.length > 1) {
      return { ok: false, detail: "ambiguous test-pack runtime" };
    }
    if (nonGeneric.length === 0) {
      return { ok: true, detail: "generic-web@1" };
    }
    const pack = nonGeneric[0]!;
    if (!pack.runtime?.sourceDir) {
      return { ok: false, detail: `${pack.id}@${pack.version} has no runtime` };
    }
    const source = resolve(this.opts.e2eDir, "../../", pack.runtime.sourceDir);
    try {
      await Promise.all([
        access(join(source, "playwright.config.ts")),
        access(join(source, "suite-manifest.json")),
        access(join(source, "tests")),
        access(resolve(this.opts.e2eDir, "src/reporters/controlReporter.ts")),
        access(resolve(this.opts.e2eDir, "../../node_modules")),
      ]);
      return {
        ok: true,
        detail: `generic-web@1 + ${pack.id}@${pack.version}`,
      };
    } catch (error) {
      return {
        ok: false,
        detail: `${pack.id}@${pack.version} runtime incomplete: ${String(error)}`,
      };
    }
  }

  /** Materializes one trusted immutable source tree for an exact pack run. */
  private async materializeSourceRuntime(
    id: string,
    version: string,
  ): Promise<{
    dir: string;
    cleanup: () => Promise<void>;
  }> {
    const pack = resolveTestPack({ id, version });
    if (!pack.runtime?.sourceDir) {
      throw new Error(`${id}@${version} has no executable runtime`);
    }
    const source = resolve(this.opts.e2eDir, "../../", pack.runtime.sourceDir);
    const safeId = id.replace(/[^a-z0-9_-]+/gi, "-");
    const dir = await mkdtemp(join(tmpdir(), `qa-test-pack-${safeId}-`));
    await cp(source, dir, { recursive: true });
    await symlink(
      resolve(this.opts.e2eDir, "../../node_modules"),
      join(dir, "node_modules"),
    );
    return {
      dir,
      cleanup: () => rm(dir, { recursive: true, force: true }),
    };
  }

  /** Rechecks the queued immutable selection against its checked-in inventory. */
  private async resolveImmutablePackSelection(
    selected: ImmutablePackRunSelection,
  ): Promise<RunStage[]> {
    const manifest = resolveTestPack({
      id: selected.packId,
      version: selected.packVersion,
    });
    if (!manifest.runtime?.sourceDir || !manifest.runtime.inventoryPath) {
      throw new Error(
        `Точный запуск требует исполняемый test pack с inventory: ${selected.packId}@${selected.packVersion}`,
      );
    }
    const { inventory } = await readVerifiedTestPackInventory({
      root: this.opts.testPackRoot ?? resolve(this.opts.e2eDir, "../.."),
      id: selected.packId,
      version: selected.packVersion,
    });
    const recommended =
      selected.selection.kind === "recommended"
        ? {
            excludeTestIds: recommendedExcludedTestIds(inventory, [
              ...(manifest.knownProductGaps ?? []),
              ...(manifest.heavyFixtures ?? []),
            ]),
          }
        : undefined;
    return packSelectionStages(selected.selection, inventory, recommended).map(
      (stage) => ({
        ...stage,
        runtime: "source" as const,
        source: { id: selected.packId, version: selected.packVersion },
      }),
    );
  }

  /**
   * Resolves an explicitly anonymous browser state. A guest run must never
   * inherit `.auth/user.json`: doing so makes the identity shown in the panel
   * differ from the identity that actually executed the test.
   */
  private async resolveGuestStorageState(): Promise<{
    path: string | null;
    authed: boolean;
  }> {
    const authDirPath = resolve(
      this.opts.e2eDir,
      process.env.QA_AUTH_DIR?.trim() || ".auth",
    );
    const guestPath = join(authDirPath, "guest.json");
    try {
      await readFile(guestPath, "utf8");
      return { path: guestPath, authed: false };
    } catch {
      return { path: null, authed: false };
    }
  }

  /** Читает catalog.json (null, если недоступен — фолбэк на grep). */
  private async readCatalog(): Promise<Parameters<typeof suiteArgs>[1]> {
    if (!this.opts.catalogPath) return null;
    try {
      return JSON.parse(
        await readFile(resolve(this.opts.catalogPath), "utf8"),
      ) as Parameters<typeof suiteArgs>[1];
    } catch {
      return null;
    }
  }

  /**
   * Ставит прогон в очередь.
   *
   * Прогон валиден, если задан `suite` ИЛИ непустой `scenarios` (список id
   * сценариев каталога). Если задан `scenarios` — он приоритетнее suite при
   * резолве стадий (см. claimAndRun).
   */
  async enqueue(input: {
    suite?: string;
    env: string;
    platforms?: string;
    scenarios?: string[];
    trigger: RunTrigger;
    /** Живой прогон (CDP screencast) — см. RunDoc.live. */
    live?: boolean;
    /** Аккаунт vault, под которым гнать прогон (см. RunDoc.accountId). */
    accountId?: string;
    /** Роль выбранного аккаунта (user|admin). */
    accountRole?: VaultRole;
    /** Имя именованной сессии аккаунта (см. RunDoc.sessionName). */
    sessionName?: string;
    /** Состояние браузера прогона (сброс кук/кэша, подмена ua/локали и т.п.). */
    browserState?: RunBrowserState;
    /**
     * Имя именованного профиля браузера (см. `BrowserProfileDoc.name`, задача
     * #31). Резолвится В СКОУПЕ активного проекта; его поля — БАЗА
     * эффективного `browserState` прогона, явный `browserState` этого же
     * вызова ПОБЕЖДАЕТ поле-в-поле (см. `mergeBrowserState` в
     * runner/browserProfile.ts). Профиль с таким именем не резолвился (нет в
     * активном проекте) — тихий игнор: прогон не падает, идёт с тем
     * `browserState`, что задан явно (как если бы `browserProfile` не было).
     */
    browserProfile?: string;
    /** Таймауты прогона (см. RunDoc.timeouts / leases.ts timeoutsEnv). */
    timeouts?: OverrideConfig["timeouts"];
    /** Reuse an already captured context (repeat/schedule/agent dry-run). */
    executionContext?: ExecutionContext;
    targetId?: string;
    safetyMode?: "safe" | "confirmed";
    /** Exact immutable pack item, never a legacy suite name or grep. */
    packSelection?: ImmutablePackRunSelection;
  }): Promise<RunDoc> {
    const scenarios = input.scenarios?.filter((s) => s.trim() !== "");
    const catalog = (await this.readCatalog()) as {
      scenarios?: Array<{
        id: string;
        title?: string;
        description?: string;
        kind?: "auto" | "semi" | "manual" | "custom" | "system";
        checks?: Array<{ text: string }>;
        steps?: import("@qa/catalog").Step[];
        sourceFile?: string;
        suites?: string[];
        envPolicy?: Record<string, "full" | "safe" | "skip">;
        destructive?: boolean;
        requires?: string[];
      }>;
      suites?: Record<string, string[]>;
    } | null;
    const selectedIds =
      scenarios && scenarios.length > 0
        ? scenarios
        : input.suite
          ? (catalog?.suites?.[input.suite] ?? [])
          : [];
    const selected = (catalog?.scenarios ?? []).filter((scenario) =>
      selectedIds.includes(scenario.id),
    );
    const customIds = selectedIds.filter((id) => id.startsWith("custom."));
    const customScope = input.executionContext?.projectId
      ? { projectId: input.executionContext.projectId }
      : await activeProjectListFilter(this.store);
    const selectedCustom =
      customIds.length > 0
        ? await this.store.customScenarios
            .find({
              id: { $in: customIds },
              archived: false,
              ...customScope,
            })
            .toArray()
        : [];
    const foundCustomIds = new Set(
      selectedCustom.map((scenario) => scenario.id),
    );
    const missingCustomIds = customIds.filter((id) => !foundCustomIds.has(id));
    if (missingCustomIds.length > 0) {
      throw new Error(
        `Кастомные сценарии не найдены в текущем проекте: ${missingCustomIds.join(", ")}`,
      );
    }
    const selectedWithCustom = [...selected, ...selectedCustom];
    const skipped = selectedWithCustom.filter(
      (scenario) => scenario.envPolicy?.[input.env] === "skip",
    );
    if (skipped.length > 0) {
      throw new Error(
        `Сценарии запрещены envPolicy для ${input.env}: ${skipped
          .map((scenario) => scenario.id)
          .join(", ")}`,
      );
    }
    // Штамп активного проекта — единая точка для ВСЕХ путей создания прогона
    // (API /runs, cron-расписания, dry_run ИИ-агента, ежедневный крон), т.к.
    // все они идут через enqueue. Молча пусто, если проект не резолвится
    // (см. activeProjectStamp) — обратная совместимость.
    const projectStamp = input.executionContext
      ? { projectId: input.executionContext.projectId }
      : await activeProjectStamp(this.store);
    let executionContext = input.executionContext;
    if (!executionContext && projectStamp.projectId) {
      const project = await getActiveProjectDoc(this.store);
      const envTargets = project.targets.filter(
        (candidate) => candidate.env === input.env,
      );
      const target = input.targetId
        ? project.targets.find((candidate) => candidate.id === input.targetId)
        : envTargets.length === 1
          ? envTargets[0]
          : undefined;
      if (!target) {
        throw new Error(
          input.targetId
            ? `У проекта «${project.name}» нет цели ${input.targetId}`
            : envTargets.length > 1
              ? `Для «${input.env}» несколько целей: передай точный targetId`
              : `У проекта «${project.name}» нет цели для окружения ${input.env}`,
        );
      }
      const targetSnapshot = snapshotTarget(target);
      executionContext = {
        projectId: projectStamp.projectId,
        targetId: target.id,
        target: targetSnapshot,
        packRefs:
          project.packRefs && project.packRefs.length > 0
            ? project.packRefs.map((ref) => ({ ...ref }))
            : [{ id: "generic-web", version: "1" }],
        ...(input.accountId ? { accountId: input.accountId } : {}),
        ...(input.accountRole ? { accountRole: input.accountRole } : {}),
        ...(input.sessionName !== undefined
          ? { sessionName: input.sessionName }
          : {}),
        ...(input.browserProfile
          ? { browserProfile: input.browserProfile }
          : {}),
        safetyMode: input.safetyMode ?? "safe",
      };
    }
    if (executionContext) {
      if (input.env !== executionContext.target.env) {
        throw new Error(
          `Цель ${executionContext.target.name} имеет env=${executionContext.target.env}, ` +
            `но запуск запросил env=${input.env}`,
        );
      }
      const targetRisk = targetRiskClass(executionContext.target);
      if (
        targetRisk === "live" &&
        executionContext.safetyMode !== "confirmed"
      ) {
        throw new Error(
          `Живая цель ${executionContext.target.name} (${executionContext.target.webUrl}) ` +
            "требует явного safetyMode=confirmed",
        );
      }
      const runtime = await this.validatePackRuntimes(
        executionContext.packRefs,
      );
      if (!runtime.ok) throw new Error(runtime.detail);
    }
    if (input.packSelection) {
      if (scenarios?.length || input.suite) {
        throw new Error(
          "точный запуск pack нельзя смешивать с suite или scenarios",
        );
      }
      if (
        !executionContext?.packRefs.some(
          (ref) =>
            ref.id === input.packSelection!.packId &&
            ref.version === input.packSelection!.packVersion,
        )
      ) {
        throw new Error("выбранный immutable pack не включён в проект прогона");
      }
      // Validate before the item enters the queue and later once more before
      // execution; the latter protects queued work after a bad DB write.
      await this.resolveImmutablePackSelection(input.packSelection);
    }

    // Именованный профиль браузера (задача #31) — профиль как БАЗА, явный
    // browserState этого вызова побеждает поле-в-поле (см. mergeBrowserState).
    // Не резолвился (имя не найдено в активном проекте) — тихий игнор,
    // эффективный browserState остаётся тем, что передан явно.
    let effectiveBrowserState = input.browserState;
    if (!input.executionContext && input.browserProfile) {
      const profile = await findBrowserProfileByName(
        this.store,
        input.browserProfile,
      );
      if (profile) {
        effectiveBrowserState = mergeBrowserState(
          browserProfileToState(profile),
          input.browserState,
        );
      }
    }

    const scenarioSnapshots = selectedWithCustom.map((scenario) => {
      const meta = scenario as typeof scenario & {
        kind?: "auto" | "semi" | "manual" | "custom" | "system";
        checks?: Array<{ text: string }>;
        sourceFile?: string;
      };
      return {
        id: scenario.id,
        title:
          typeof scenario.title === "string" && scenario.title.trim() !== ""
            ? scenario.title
            : scenario.id,
        ...(typeof scenario.description === "string"
          ? { description: scenario.description }
          : {}),
        ...(meta.kind
          ? { kind: meta.kind }
          : scenario.id.startsWith("custom.")
            ? { kind: "custom" as const }
            : {}),
        ...(Array.isArray(meta.checks)
          ? { checks: meta.checks.map((check) => ({ ...check })) }
          : {}),
        ...(Array.isArray(scenario.steps)
          ? { steps: scenario.steps.map((step) => ({ ...step })) }
          : {}),
        ...(typeof meta.sourceFile === "string"
          ? { sourceFile: meta.sourceFile }
          : {}),
      };
    });

    const doc: RunDoc = {
      seq: await this.store.nextRunSeq(),
      suite: input.suite ?? "",
      env: input.env,
      platforms: input.platforms ?? "",
      trigger: input.trigger,
      status: "queued",
      createdAt: new Date(),
      ...(scenarios && scenarios.length > 0 ? { scenarios } : {}),
      ...(typeof input.live === "boolean" ? { live: input.live } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
      ...(input.accountRole ? { accountRole: input.accountRole } : {}),
      ...(input.sessionName !== undefined
        ? { sessionName: input.sessionName }
        : {}),
      ...(effectiveBrowserState ? { browserState: effectiveBrowserState } : {}),
      ...(input.browserProfile ? { browserProfile: input.browserProfile } : {}),
      ...(input.timeouts ? { timeouts: input.timeouts } : {}),
      ...(input.packSelection ? { packSelection: input.packSelection } : {}),
      ...(executionContext ? { executionContext } : {}),
      snapshot: {
        capturedAt: new Date(),
        ...(input.suite ? { suite: input.suite } : {}),
        scenarios: scenarioSnapshots,
        ...(executionContext ? { executionContext } : {}),
      },
      ...projectStamp,
    };
    const res = await this.store.runs.insertOne(doc);
    doc._id = res.insertedId;
    log.info("run enqueued", {
      seq: doc.seq,
      suite: doc.suite,
      env: doc.env,
      scenarios: doc.scenarios?.length ?? 0,
      packSelection: doc.packSelection?.selection.kind ?? null,
      live: doc.live === true,
    });
    return doc;
  }

  /**
   * Read-only Playwright inspection for the AI agent. URL is constrained to the
   * active target origin; storage state is materialized locally and never leaves
   * this process or the resulting text snapshot.
   */
  async inspectPage(input: {
    url?: string;
    env: string;
    accountId?: string;
    accountRole?: VaultRole;
    sessionName?: string;
    executionContext?: ExecutionContext;
  }): Promise<BrowserInspection> {
    const active = input.executionContext
      ? null
      : await getActiveProjectAndTarget(this.store);
    const project = active?.project;
    const target = input.executionContext?.target ?? active?.target;
    if (!target)
      throw new Error(
        "browser_inspect: у активного проекта нет целевой страницы",
      );
    const targetUrl = new URL(target.webUrl);
    const requested = new URL(
      input.url?.trim() || target.webUrl,
      target.webUrl,
    );
    if (
      requested.origin !== targetUrl.origin ||
      !["http:", "https:"].includes(requested.protocol)
    ) {
      throw new Error(
        "browser_inspect: разрешён только URL активной цели проекта",
      );
    }
    const state = await this.resolveSessionState({
      seq: 0,
      suite: "agent-inspect",
      env: input.env,
      platforms: "",
      trigger: { type: "api", actor: "ai-agent" },
      status: "running",
      createdAt: new Date(),
      ...(input.accountId ? { accountId: input.accountId } : {}),
      ...(input.accountRole ? { accountRole: input.accountRole } : {}),
      ...(input.sessionName !== undefined
        ? { sessionName: input.sessionName }
        : {}),
      ...(input.executionContext
        ? {
            projectId: input.executionContext.projectId,
            executionContext: input.executionContext,
          }
        : project
          ? { projectId: String(project._id) }
          : {}),
    });
    const consoleErrors: string[] = [];
    const networkFailures: string[] = [];
    const { chromium } = await import("playwright");
    const browser = await chromium.launch(chromiumLaunchOptions());
    try {
      const context = await browser.newContext(
        state.customStoragePath
          ? { storageState: state.customStoragePath }
          : undefined,
      );
      try {
        const page = await context.newPage();
        page.on("console", (message) => {
          if (message.type() === "error")
            consoleErrors.push(message.text().slice(0, 500));
        });
        page.on("requestfailed", (request) =>
          networkFailures.push(
            `${request.method()} ${request.url()} ${request.failure()?.errorText ?? "failed"}`.slice(
              0,
              700,
            ),
          ),
        );
        await page.goto(requested.toString(), {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        });
        await page.waitForTimeout(500);
        // Строка намеренно самодостаточна: tsx/esbuild добавляет helper
        // `__name` внутрь сериализуемых функций, которого нет в page context.
        const snapshot = (await page.evaluate(`(() => {
          const clean = (value, max) =>
            (value || "").replace(/\\s+/g, " ").trim().slice(0, max);
          const visible = (element) => {
            const style = window.getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.visibility !== "hidden" &&
              style.display !== "none" &&
              rect.width > 0 &&
              rect.height > 0;
          };
          const elements = Array.from(document.querySelectorAll(
            "button,a,input,textarea,select,[role='button'],[role='link'],[role='textbox'],[role='checkbox'],[role='tab']"
          )).filter(visible).slice(0, 160).map((element) => ({
            tag: element.tagName.toLowerCase(),
            role: clean(element.getAttribute("role"), 40) || undefined,
            name: clean(
              element.getAttribute("aria-label") ||
              element.getAttribute("title") ||
              element.textContent,
              180
            ),
            type: element.tagName === "INPUT" ? element.type : undefined,
            placeholder:
              clean(element.getAttribute("placeholder"), 120) || undefined
          }));
          return {
            title: clean(document.title, 300),
            text: clean(document.body && document.body.innerText, 8000),
            elements
          };
        })()`)) as {
          title: string;
          text: string;
          elements: Array<{
            tag: string;
            role?: string;
            name: string;
            type?: string;
            placeholder?: string;
          }>;
        };
        return {
          url: page.url(),
          ...snapshot,
          consoleErrors: consoleErrors.slice(0, 20),
          networkFailures: networkFailures.slice(0, 20),
          authenticated: state.authed,
        };
      } finally {
        await context.close().catch(() => {});
      }
    } finally {
      await browser.close().catch(() => {});
      await state.cleanup?.().catch(() => {});
    }
  }

  /**
   * Запускает фоновый цикл обработки очереди. На каждом тике доклеймивает
   * прогоны, пока активных меньше {@link maxConcurrent} и в очереди есть
   * подходящие (свободный аккаунт) — исполнение каждого идёт асинхронно, тик их
   * не дожидается.
   */
  start(pollMs = 3000): void {
    const tick = async (): Promise<void> => {
      try {
        while (this.active.size < this.maxConcurrent) {
          const claimed = await this.claimAndRun();
          if (!claimed) break; // очередь пуста или все аккаунты заняты
        }
      } catch (err) {
        log.error("runner tick failed", { err: String(err) });
      }
      this.loopTimer = setTimeout(tick, pollMs);
    };
    this.loopTimer = setTimeout(tick, pollMs);
  }

  async shutdown(): Promise<void> {
    if (this.loopTimer) clearTimeout(this.loopTimer);
    for (const a of this.active.values()) {
      a.stopping = true;
      const pid = a.child?.pid;
      if (pid !== undefined) {
        signalProcessTree(pid, collectProcessTree(pid), "SIGTERM");
      }
    }
  }

  /**
   * Atomically cancels a queued run, or stops its active process tree.
   * Only the winner of the queued-state transition delivers finalization.
   * Terminal/unknown runs return false; a racing local claim is awaited.
   *
   * Сигнал шлётся ВСЕМУ дереву процессов стадии (см. {@link signalProcessTree}),
   * включая браузер, ушедший в свою сессию (setsid) — иначе он осиротел бы и
   * висел. Снимок дерева берём ДО SIGTERM. Если через 5 c что-то из снимка
   * выжило (playwright/браузер проигнорировали SIGTERM) — добиваем тем же
   * снимком SIGKILL. Отправка мёртвому pid (ESRCH) безвредна.
   */
  async stop(seq: number): Promise<boolean> {
    let active = this.active.get(seq);
    if (!active) {
      const cancelled = await this.store.runs.findOneAndUpdate(
        { seq, status: "queued" },
        { $set: { status: "stopped", finishedAt: new Date() } },
        { returnDocument: "after" },
      );
      if (cancelled) {
        await this.finishRun(seq);
        return true;
      }
      // A claim may already have changed Mongo to running while its response
      // has not yet registered the process locally. Wait for that handoff.
      await this.claiming.get(seq);
      active = this.active.get(seq);
      if (!active) return false;
    }
    active.stopping = true;
    const pid = active.child?.pid;
    if (pid !== undefined) {
      const tree = collectProcessTree(pid);
      signalProcessTree(pid, tree, "SIGTERM");
      const timer = setTimeout(
        () => signalProcessTree(pid, tree, "SIGKILL"),
        5000,
      );
      timer.unref();
    }
    return true;
  }

  /**
   * Сбрасывает «осиротевшие» running-прогоны прошлого процесса в status:"error".
   *
   * После жёсткого рестарта (SIGKILL/краш) в БД остаются прогоны со
   * status:"running", которых уже никто не исполняет — «зомби». Вызывать ОДИН
   * раз при старте, ДО {@link start} (пул `this.active` ещё пуст, поэтому все
   * running гарантированно осиротевшие). Это освобождает место в пуле и лок
   * аккаунта, иначе прогон завис бы running навсегда.
   *
   * По умолчанию (1 инстанс) безопасно сбрасывать ВСЕ running. Для мультиинстанса
   * (если появится) фильтр стоит сузить по своему runnerId / устаревшему
   * heartbeatAt, чтобы не трогать живые прогоны соседнего инстанса.
   */
  async reclaimStale(): Promise<void> {
    const now = new Date();
    const res = await this.store.runs.updateMany(
      { status: "running" },
      {
        $set: {
          status: "error",
          finishedAt: now,
          errorMessage: "прервано рестартом control-plane",
        },
      },
    );
    if (res.modifiedCount > 0) {
      log.warn("reclaimed stale running runs on start", {
        count: res.modifiedCount,
      });
    }
  }

  /** Vault для сессий: opts.vault приоритетнее, иначе ленивый фолбэк из env. */
  private resolveVault(): Vault | null {
    if (this.opts.vault) return this.opts.vault;
    if (this.vaultFallback === undefined) {
      try {
        this.vaultFallback = new Vault(
          this.store,
          process.env.QA_VAULT_KEY ?? "",
        );
      } catch (err) {
        // Невалидный ключ — фолбэк недоступен (прогон пойдёт с диска/гостя).
        log.warn("vault fallback init failed", { err: String(err) });
        this.vaultFallback = null;
      }
    }
    return this.vaultFallback;
  }

  /**
   * Резолвит storageState прогона: если задан аккаунт (accountId/accountRole) и
   * в vault есть валидная сессия — материализует её во временный файл ВНЕ
   * каталога артефактов (используется и для web-auth-стадий как
   * QA_AUTH_STORAGE_STATE, и для custom-стадии как QA_CUSTOM_STORAGE_STATE).
   * Explicit account selection is strict: a missing/expired session is an
   * actionable preflight error. An omitted account is always a true guest.
   *
   * Выбор аккаунта — реальный: email берётся из `run.accountId` (accountId =
   * email аккаунта) и прокидывается в vault, чтобы поднялась сессия ИМЕННО
   * выбранного аккаунта, а не последняя по env+role среди всех. `run.sessionName`
   * (если задан) дополнительно сужает выбор до конкретной именованной сессии
   * этого аккаунта (см. VaultSessionDoc.name).
   *
   * Резолв СКОУПИТСЯ ПО ПРОЕКТУ ПРОГОНА (`run.projectId`, задача #18, см.
   * runner/sessionMaterialize.ts) — НЕ по текущему активному проекту панели:
   * тот мог уже смениться к моменту фактического исполнения (прогон висел в
   * очереди или исполняется параллельно с переключением проекта в панели).
   * Легаси-прогоны без `projectId` (заведённые до «Проектов») резолвят сессию
   * буквально как раньше (без скоупа вовсе, см. Vault.getSession).
   *
   * @param run Прогон (env + опциональные accountId/accountRole/sessionName/projectId).
   * @returns Пути storageState + очистка + флаг authed/источник (для лога).
   */
  private async resolveSessionState(run: RunDoc): Promise<{
    /** Путь для QA_AUTH_STORAGE_STATE (только для vault-сессии; иначе null). */
    authStoragePath: string | null;
    /** Путь для QA_CUSTOM_STORAGE_STATE (vault-сессия или диск/гость). */
    customStoragePath: string | null;
    /** Очистка временного файла vault-сессии (null, если файла нет). */
    cleanup: (() => Promise<void>) | null;
    authed: boolean;
    source: "vault" | "disk" | "guest";
  }> {
    if (run.accountId || run.accountRole) {
      const vault = this.resolveVault();
      const role: VaultRole = run.accountRole ?? "user";
      if (vault) {
        try {
          // accountId = email выбранного аккаунта: прокидываем в vault, чтобы
          // поднять сессию именно его (а не последнюю по env+role). sessionName
          // (если задан) сужает выбор до конкретной именованной сессии аккаунта.
          // run.projectId — скоуп ИМЕННО проекта прогона (не активного проекта
          // панели на текущий момент, см. materializeSession/getSession).
          const session = await materializeSession(
            vault,
            run.env,
            role,
            run.accountId,
            run.sessionName,
            run.projectId,
          );
          if (session) {
            log.info("run session resolved", {
              seq: run.seq,
              source: "vault",
              role,
              authed: true,
            });
            return {
              authStoragePath: session.path,
              customStoragePath: session.path,
              cleanup: session.cleanup,
              authed: true,
              source: "vault",
            };
          }
        } catch (err) {
          log.warn("vault session lookup failed", {
            seq: run.seq,
            err: String(err),
          });
          throw err;
        }
      }
      throw new Error(
        `Для выбранного аккаунта нет валидной сессии: ${run.accountId ?? role}`,
      );
    }
    const guest = await this.resolveGuestStorageState();
    log.info("run session resolved", {
      seq: run.seq,
      source: "guest",
      authed: false,
    });
    return {
      authStoragePath: null,
      customStoragePath: guest.path,
      cleanup: null,
      authed: false,
      source: "guest",
    };
  }

  /**
   * Compatibility adapter for the immutable Maracuya runtime only.
   *
   * The platform keeps a generic per-target `logSource`; this pack's upstream
   * OTP reader already has a proven Grafana contract, so we map the target
   * configuration into child-process variables at the last possible moment.
   * No secret is added to RunDoc, executionContext, runner logs, or artifacts.
   * A future pack may implement another adapter without changing project data.
   */
  private async maracuyaOtpEnv(run: RunDoc): Promise<Record<string, string>> {
    const context = run.executionContext;
    if (!context || !ObjectId.isValid(context.projectId)) return {};
    const project = await this.store.projects.findOne({
      _id: new ObjectId(context.projectId),
    });
    const target = project?.targets.find(
      (item) => item.id === context.targetId,
    );
    const source = target?.logSource;
    // The upstream runtime knows Grafana's login/session + container-label
    // protocol. Direct Loki or a disabled source stay generic but cannot be
    // silently misrepresented as a working OTP channel.
    if (source?.provider !== "grafana-loki") return {};
    const vault = this.resolveVault();
    const password = source.passwordEnc
      ? vault?.openOpaqueSecret(source.passwordEnc)
      : source.password;
    if (!source.url || !source.user || !source.datasourceUid || !password) {
      log.warn("maracuya otp adapter unavailable", {
        seq: run.seq,
        reason: "target grafana configuration incomplete",
      });
      return {};
    }
    return {
      E2E_CODE_STRATEGY: "grafana",
      GRAFANA_URL: source.url,
      GRAFANA_USER: source.user,
      GRAFANA_PASSWORD: password,
      GRAFANA_LOKI_DS: source.datasourceUid,
      ...(source.gatewayContainer
        ? { GRAFANA_GATEWAY_CONTAINER: source.gatewayContainer }
        : {}),
    };
  }

  /**
   * Завершающие действия прогона (после записи финального статуса): закрытие
   * live-сессии, безопасный вызов onRunFinished и ретенция. Вызывается ровно
   * один раз на прогон (из finally executeRun); все шаги защищены от исключений.
   *
   * @param seq Номер завершённого прогона.
   */
  private async finishRun(seq: number): Promise<void> {
    // Прогон покинул running — закрываем live-SSE (если был).
    this.opts.hub?.end(seq);
    if (this.opts.onRunFinished) {
      try {
        const run = await this.store.runs.findOne({ seq });
        if (run) await this.opts.onRunFinished(run);
      } catch (err) {
        log.warn("onRunFinished callback failed", { seq, err: String(err) });
      }
    }
    await this.applyRetention().catch((err) =>
      log.warn("retention failed", { err: String(err) }),
    );
  }

  /**
   * Пробует заклеймить один прогон из очереди и запустить его исполнение
   * (асинхронно, НЕ дожидаясь завершения). Возвращает true, если прогон
   * заклеймлен и запущен; false — если клеймить нечего (очередь пуста, все
   * подходящие прогоны заняты локом аккаунта или перехвачены другим инстансом).
   *
   * Порядок: собираем занятые ключи аккаунтов активных прогонов → берём из
   * очереди кандидатов (FIFO) первый со свободным аккаунтом → атомарно клеймим
   * ИМЕННО его по _id (несколько инстансов не заберут один документ). При
   * проигрыше гонки возвращаем false (следующий тик попробует снова).
   */
  private async claimAndRun(): Promise<boolean> {
    // Занятые аккаунты активных прогонов (in-process лок): гость (null) не в счёт.
    const lockedKeys = new Set<string>();
    for (const a of this.active.values()) {
      if (a.lockKey !== null) lockedKeys.add(a.lockKey);
    }
    // Кандидаты очереди FIFO; выбираем первый со свободным аккаунтом.
    const candidates = await this.store.runs
      .find({ status: "queued" })
      .sort({ createdAt: 1 })
      .toArray();
    const target = pickClaimable(candidates, lockedKeys);
    if (!target) return false;

    let finishClaim!: () => void;
    const claimReady = new Promise<void>((resolveClaim) => {
      finishClaim = resolveClaim;
    });
    this.claiming.set(target.seq, claimReady);
    try {
      const now = new Date();
      // Атомарный claim КОНКРЕТНОГО документа (гарда по _id + status:"queued") —
      // при гонке двух инстансов победит один, второй получит null.
      const claimed = await this.store.runs.findOneAndUpdate(
        { _id: target._id, status: "queued" },
        {
          $set: {
            status: "running",
            startedAt: now,
            runnerId: this.runnerId,
            leasedAt: now,
            heartbeatAt: now,
            // Обнуляем live-прогресс и инкрементальный perTest на старте прогона:
            // события репортера наполнят их заново, финальный парс JSON заменит.
            progress: { current: null, done: 0, total: 0 },
            perTest: [],
          },
        },
        { returnDocument: "after" },
      );
      if (!claimed) return false; // документ перехватил другой инстанс — не гонимся

      this.active.set(claimed.seq, {
        runId: String(claimed._id),
        child: null,
        stopping: false,
        lockKey: accountLockKey(claimed),
      });
      // Live-прогон: открываем live-сессию в реестре кадров СРАЗУ после клейма —
      // как только статус атомарно стал "running". Раньше begin() звался поздно
      // (в executeRun, после резолва каталога/vault/стадий), и в этом окне
      // подписка панели на GET /runs/:seq/live возвращала "inactive" (см.
      // live/hub.ts) — экран навсегда застревал на «загрузке» (cold-start).
      // begin идемпотентен и вызывается ровно здесь (единственный call для live).
      if (claimed.live === true) this.opts.hub?.begin(claimed.seq);
      // Исполнение — асинхронно; тик не блокируется на прогоне (пул параллелит).
      void this.executeRun(claimed);
      return true;
    } finally {
      if (this.claiming.get(target.seq) === claimReady)
        this.claiming.delete(target.seq);
      finishClaim();
    }
  }

  /**
   * Исполняет заклеймленный прогон: резолвит стадии, спавнит playwright по
   * стадиям, пишет финальный статус. По завершении (в т.ч. при ошибке) чистит
   * временный storageState, снимает прогон с пула (освобождая лок аккаунта) и
   * вызывает завершающие действия (см. {@link finishRun}).
   *
   * @param claimed Заклеймленный прогон (status=running).
   */
  private async executeRun(claimed: RunDoc): Promise<void> {
    const seq = claimed.seq;
    const active = this.active.get(seq);
    const artifacts = resolve(this.opts.artifactsDir, `run-${seq}`);
    let cleanupSession: (() => Promise<void>) | null = null;
    let cleanupPackRuntime: (() => Promise<void>) | null = null;
    let sourceRuntimeDir: string | null = null;
    try {
      await mkdir(artifacts, { recursive: true });

      // storageState прогона: vault-сессия (мульти-аккаунт) или диск/гость.
      // Vault-сессия материализуется во временный файл ВНЕ artifacts (её не
      // должна раздавать статика /artifacts), см. resolveSessionState.
      const session = await this.resolveSessionState(claimed);
      cleanupSession = session.cleanup;

      // Стадии: авторизованные спеки делят один аккаунт и НЕ параллелятся между
      // собой (workers=1), гостевые проекты — параллельно, но щадяще для стенда
      // (workers=4). --retries=1 впитывает сетевые флаки живого стенда.
      //
      // Приоритет — явный список сценариев (scenarios): резолвим его в файлы;
      // иначе — обычная суита.
      const catalog = await this.readCatalog();
      let stages: RunStage[];
      let unknownIds: string[] = [];
      const packSelection = parseImmutablePackRunSelection(
        claimed.packSelection,
      );
      if (claimed.packSelection !== undefined && !packSelection) {
        throw new Error("в очереди повреждён immutable выбор test pack");
      }
      if (packSelection) {
        if (claimed.scenarios?.length || claimed.suite) {
          throw new Error(
            "immutable выбор test pack нельзя смешивать с suite или scenarios",
          );
        }
        const ref = claimed.executionContext?.packRefs.find(
          (candidate) =>
            candidate.id === packSelection.packId &&
            candidate.version === packSelection.packVersion,
        );
        if (!ref) {
          throw new Error(
            "immutable pack выбора больше не принадлежит проекту прогона",
          );
        }
        stages = await this.resolveImmutablePackSelection(packSelection);
      } else if (claimed.scenarios && claimed.scenarios.length > 0) {
        const resolved = scenarioStages(claimed.scenarios, catalog);
        stages = resolved.stages;
        unknownIds = resolved.unknownIds;
        // Кастомные сценарии: выгружаем из Mongo во временный файл и добавляем
        // стадию с generic-спекой (workers=1 — щадяще для chat-шагов).
        if (resolved.customIds.length > 0) {
          const found = await resolveRunCustomScenarios(
            this.store,
            claimed,
            resolved.customIds,
          );
          const foundIds = new Set(found.map((c) => c.id));
          for (const id of resolved.customIds) {
            if (!foundIds.has(id)) unknownIds.push(id);
          }
          if (found.length > 0) {
            const file = join(artifacts, "custom-scenarios.json");
            const assetIds = [
              ...new Set(
                found.flatMap((scenario) => assetIdsFromSteps(scenario.steps)),
              ),
            ];
            let testAssetsManifest: string | undefined;
            if (assetIds.length > 0) {
              if (!this.opts.testAssetsDir) {
                throw new Error(
                  "upload_asset недоступен: QA_TEST_ASSETS_DIR не настроен",
                );
              }
              const projectId =
                claimed.executionContext?.projectId ?? claimed.projectId;
              if (!projectId) {
                throw new Error(
                  "upload_asset недоступен: у прогона нет projectId",
                );
              }
              const assets = await this.store.testAssets
                .find({ id: { $in: assetIds }, projectId, archived: false })
                .toArray();
              const byId = new Map(assets.map((asset) => [asset.id, asset]));
              const missing = assetIds.filter(
                (id) =>
                  !byId.has(id) ||
                  !testAssetExists(this.opts.testAssetsDir!, byId.get(id)!),
              );
              if (missing.length > 0) {
                throw new Error(
                  `test-assets недоступны для запуска: ${missing.join(", ")}`,
                );
              }
              testAssetsManifest = join(artifacts, "test-assets.json");
              await writeFile(
                testAssetsManifest,
                JSON.stringify(
                  assetIds.map((id) => {
                    const asset = byId.get(id)!;
                    return {
                      id: asset.id,
                      fileName: asset.fileName,
                      mimeType: asset.mimeType,
                      relativePath: asset.storageKey,
                    };
                  }),
                  null,
                  2,
                ),
                "utf8",
              );
            }
            await writeFile(
              file,
              JSON.stringify(
                found.map((c) => ({
                  id: c.id,
                  title: c.title,
                  steps: c.steps,
                })),
                null,
                2,
              ),
              "utf8",
            );
            // Only the explicitly selected Vault account supplies custom auth.
            // Anonymous runs use empty browser state, never ambient user.json.
            stages.push(
              buildCustomStage(
                file,
                session.customStoragePath,
                testAssetsManifest,
                this.opts.testAssetsDir,
                session.authed ? "login" : "guest",
              ),
            );
            log.info("custom scenarios resolved", {
              seq,
              count: found.length,
              authed: session.authed,
              source: session.source,
            });
          }
        }
        if (unknownIds.length > 0) {
          log.warn("run has unresolved scenarios", { seq, unknownIds });
        }
        // Ни одного валидного файла — завершаем прогон ошибкой, не спавним ничего.
        if (stages.length === 0) {
          const msg = `не удалось резолвить ни одного сценария (неизвестные/ручные: ${unknownIds.join(", ")})`;
          await this.store.runs.updateOne(
            { _id: claimed._id },
            {
              $set: {
                status: "error",
                finishedAt: new Date(),
                stats: { passed: 0, failed: 0, skipped: 0, flaky: 0 },
                errorMessage: msg,
              },
            },
          );
          log.error("run finished with no runnable scenarios", {
            seq,
            unknownIds,
          });
          return; // finally почистит сессию/пул и вызовет finishRun
        }
      } else {
        const legacyMaracuyaRef = claimed.executionContext?.packRefs.find(
          (ref) => ref.id === "maracuya",
        );
        stages = legacyMaracuyaRef
          ? maracuyaSuiteStages(claimed.suite, catalog)
          : suiteStages(claimed.suite, catalog);
      }

      // Live-прогон (CDP screencast, вариант A): одна наблюдаемая сессия —
      // без дробления на параллельные guest/auth стадии, workers=1.
      if (claimed.live === true) {
        // live-сессия в реестре кадров уже начата в claimAndRun сразу после
        // клейма (см. там hub.begin) — здесь только схлопываем стадии.
        stages = [collapseToLiveStage(stages)];
      }

      const stageSource = stages.find(
        (stage) => stage.runtime === "source",
      )?.source;
      if (stages.some((stage) => stage.runtime === "source") && !stageSource) {
        throw new Error("стадия точного test pack не содержит source runtime");
      }
      const legacyMaracuyaRef =
        stageSource === undefined &&
        stages.some((stage) => stage.runtime === "maracuya")
          ? claimed.executionContext?.packRefs.find(
              (ref) => ref.id === "maracuya",
            )
          : undefined;
      const runtimeSource = stageSource ?? legacyMaracuyaRef;
      if (runtimeSource) {
        const runtime = await this.materializeSourceRuntime(
          runtimeSource.id,
          runtimeSource.version,
        );
        sourceRuntimeDir = runtime.dir;
        cleanupPackRuntime = runtime.cleanup;
      }
      // OTP and account environment adapters belong only to the Maracuya
      // source itself. A generic/custom run in a project that merely also has
      // a Maracuya pack must not inherit these product-specific variables.
      const usesMaracuyaSource = runtimeSource?.id === "maracuya";
      const maracuyaOtpEnv = usesMaracuyaSource
        ? await this.maracuyaOtpEnv(claimed)
        : {};
      if (
        usesMaracuyaSource &&
        claimed.accountRole === "admin" &&
        claimed.accountId
      ) {
        throw new Error(
          "Maracuya pack пока не умеет применять Vault-сессию администратора: upstream требует отдельные admin credentials. Выбери user-аккаунт или гостевой запуск.",
        );
      }

      // Общие для всех стадий env прогона: состояние браузера (QA_BROWSER_*),
      // таймауты (QA_TIMEOUT_* — см. код-ревью #32) и путь к vault-сессии
      // (QA_AUTH_STORAGE_STATE — для проекта web-auth).
      const runEnv: Record<string, string> = {
        ...browserStateEnv(claimed.browserState),
        ...timeoutsEnv(claimed.timeouts),
        ...(claimed.executionContext
          ? {
              WEB_URL: claimed.executionContext.target.webUrl,
              ...(claimed.executionContext.target.apiUrl
                ? { API_URL: claimed.executionContext.target.apiUrl }
                : {}),
              ...(claimed.executionContext.target.adminUrl
                ? { ADMIN_URL: claimed.executionContext.target.adminUrl }
                : {}),
              ...(claimed.executionContext.target.endpoints
                ? Object.fromEntries(
                    Object.entries(
                      claimed.executionContext.target.endpoints,
                    ).map(([name, url]) => [
                      `${name.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}_URL`,
                      url,
                    ]),
                  )
                : {}),
              ...(claimed.executionContext.target.sessionCookieName
                ? {
                    E2E_SESSION_COOKIE_NAME:
                      claimed.executionContext.target.sessionCookieName,
                  }
                : {}),
              ...(claimed.executionContext.target.sessionCookieDomain
                ? {
                    SESSION_COOKIE_DOMAIN:
                      claimed.executionContext.target.sessionCookieDomain,
                  }
                : {}),
            }
          : {}),
        ...(session.authStoragePath
          ? { QA_AUTH_STORAGE_STATE: session.authStoragePath }
          : {}),
        ...maracuyaOtpEnv,
        ...(usesMaracuyaSource ? maracuyaAccountEnv(claimed, session) : {}),
      };

      let tail = "";
      let anyExitNonZero = false;
      const allPerTest: RunTestResult[] = [];

      for (let i = 0; i < stages.length && !(active?.stopping ?? false); i++) {
        const stage = stages[i]!;
        // Heartbeat на старте каждой стадии: отмечает, что прогон жив (для
        // детекта зависших аренд/мультиинстанса; при 1 инстансе — доп. страховка,
        // reclaimStale и так сбросит running при рестарте). Не валим прогон, если
        // запись heartbeat не удалась.
        await this.store.runs
          .updateOne(
            { _id: claimed._id },
            { $set: { heartbeatAt: new Date() } },
          )
          .catch(() => {});
        const jsonOut = join(artifacts, `results-${i + 1}.json`);
        const htmlDir = join(
          artifacts,
          i === 0 ? "html-report" : `html-report-${i + 1}`,
        );
        // Каждая стадия пишет медиа-артефакты (видео/скрин/trace) в свой output под
        // каталогом прогона — тогда они раздаются статикой /artifacts и не стираются
        // очисткой output соседней стадии.
        const outputDir = join(artifacts, `test-results-${i + 1}`);
        const args = [
          "playwright",
          "test",
          ...stage.args,
          `--workers=${stage.workers}`,
          "--retries=1",
          `--output=${outputDir}`,
          // controlReporter шлёт live-события прогресса в control-plane
          // (fire-and-forget; активен только при непустом QA_CONTROL_URL).
          stage.runtime === "source" || stage.runtime === "maracuya"
            ? `--reporter=json,html,${resolve(
                this.opts.e2eDir,
                "src/reporters/controlReporter.ts",
              )}`
            : "--reporter=json,html,./src/reporters/controlReporter.ts",
        ];
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          ...(stage.env ?? {}),
          // runEnv (браузер/сессия) поверх stage.env, но НИЖЕ служебных QA_* —
          // QA_CUSTOM_STORAGE_STATE из stage.env уже задан vault-путём, не трём.
          ...runEnv,
          QA_ENV: executionProfile(claimed),
          QA_PLATFORMS: claimed.platforms || "",
          QA_RUN_SEQ: String(seq),
          // Адрес control-plane и секрет для controlReporter (см. reporters/).
          QA_CONTROL_URL: this.opts.controlPort
            ? `http://127.0.0.1:${this.opts.controlPort}`
            : "",
          QA_INTERNAL_SECRET: this.opts.internalSecret ?? "",
          PLAYWRIGHT_JSON_OUTPUT_NAME: jsonOut,
          PLAYWRIGHT_HTML_REPORT: htmlDir,
          PLAYWRIGHT_HTML_OPEN: "never",
          PW_TEST_REPORTER: "",
          ...(usesMaracuyaSource ? { QA_RUNNER: "1" } : {}),
          // Признак live-режима для теста/фикстур (см. QA-контракт): включает
          // отправку кадров CDP screencast в control-plane.
          ...(claimed.live === true ? { QA_LIVE: "1" } : {}),
        };

        log.info("run stage started", {
          seq,
          stage: `${i + 1}/${stages.length}`,
          args: args.join(" "),
        });
        const child = spawn("npx", args, {
          cwd:
            (stage.runtime === "source" || stage.runtime === "maracuya") &&
            sourceRuntimeDir
              ? sourceRuntimeDir
              : resolve(this.opts.e2eDir),
          env,
          stdio: ["ignore", "pipe", "pipe"],
          // Своя группа процессов: остановка шлёт сигнал ВСЕЙ группе
          // (npx + playwright + воркеры + браузер) через killStageTree,
          // иначе SIGTERM ушёл бы только в npx и не дошёл бы до playwright.
          detached: true,
        });
        if (active) active.child = child;
        const keepTail = (chunk: Buffer): void => {
          tail = (tail + chunk.toString()).slice(-8000);
        };
        child.stdout?.on("data", keepTail);
        child.stderr?.on("data", keepTail);

        const exitCode: number = await new Promise((resolveExit) => {
          child.on("close", (code) => resolveExit(code ?? -1));
        });
        if (active) active.child = null;
        if (exitCode !== 0) anyExitNonZero = true;

        const parsed = await parseResults(
          jsonOut,
          resolve(this.opts.artifactsDir),
        );
        allPerTest.push(...parsed.perTest);
      }

      // Итоговые статы — суммой по всем стадиям (по perTest, не по сырым stats).
      const stats =
        allPerTest.length > 0
          ? {
              passed: allPerTest.filter((t) => t.status === "passed").length,
              failed: allPerTest.filter((t) => t.status === "failed").length,
              skipped: allPerTest.filter((t) => t.status === "skipped").length,
              flaky: allPerTest.filter((t) => t.status === "flaky").length,
            }
          : null;
      const perTest = allPerTest;
      const stopping = active?.stopping ?? false;
      const status: RunDoc["status"] = stopping
        ? "stopped"
        : stats
          ? stats.failed > 0
            ? "failed"
            : "passed"
          : anyExitNonZero
            ? "error"
            : "passed";

      // Сообщение об ошибке/предупреждении: неизвестные сценарии отмечаем даже при
      // успехе (прогон не падает, если остался хоть один валидный файл).
      const unknownNote =
        unknownIds.length > 0
          ? `неизвестные/ручные сценарии пропущены: ${unknownIds.join(", ")}`
          : "";
      const errorMessage =
        status === "error"
          ? [unknownNote, tail.slice(-2000)].filter(Boolean).join("\n")
          : unknownNote;

      await this.store.runs.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status,
            finishedAt: new Date(),
            stats: stats ?? { passed: 0, failed: 0, skipped: 0, flaky: 0 },
            // Финальный парс JSON-репорта — источник истины: заменяет
            // инкрементальный perTest целиком (снимает дубли от ретраев).
            perTest: perTest.slice(0, 500),
            "progress.current": null,
            artifactsPath: artifacts,
            ...(errorMessage ? { errorMessage } : {}),
          },
        },
      );
      log.info("run finished", {
        seq,
        status,
        anyExitNonZero,
        unknownIds: unknownIds.length,
      });
    } catch (err) {
      // Непредвиденный сбой исполнения — помечаем прогон ошибкой (если ещё
      // running) и НЕ валим цикл раннера (остальные прогоны пула живут).
      log.error("run execution failed", { seq, err: String(err) });
      await this.store.runs
        .updateOne(
          { _id: claimed._id, status: "running" },
          {
            $set: {
              status: "error",
              finishedAt: new Date(),
              stats: { passed: 0, failed: 0, skipped: 0, flaky: 0 },
              errorMessage: String(err).slice(0, 2000),
            },
          },
        )
        .catch(() => {});
    } finally {
      // Тщательная очистка временного storageState vault-сессии (в т.ч. при
      // ошибке), снятие прогона с пула (освобождает лок аккаунта) и общие
      // завершающие действия (live-end, onRunFinished, ретенция) — ровно раз.
      if (cleanupSession) {
        await cleanupSession().catch((e) =>
          log.warn("session cleanup failed", { seq, err: String(e) }),
        );
      }
      if (cleanupPackRuntime) {
        await cleanupPackRuntime().catch((e) =>
          log.warn("test-pack cleanup failed", { seq, err: String(e) }),
        );
      }
      this.active.delete(seq);
      await this.finishRun(seq);
    }
  }

  /**
   * Удаляет артефакты прогонов сверх лимита ретенции (сам RunDoc остаётся) и
   * заодно чистит их полный журнал шагов (`run_events`) — без этого коллекция
   * растёт бесконечно даже после того, как артефакты уже подчищены.
   */
  private async applyRetention(): Promise<void> {
    const keep = this.opts.retentionRuns;
    const old = await this.store.runs
      .find({ artifactsPath: { $exists: true } })
      .sort({ seq: -1 })
      .skip(keep)
      .toArray();
    for (const run of old) {
      if (!run.artifactsPath) continue;
      await rm(run.artifactsPath, { recursive: true, force: true });
      await this.store.runs.updateOne(
        { _id: run._id },
        { $unset: { artifactsPath: "" } },
      );
      await this.store.runEvents.deleteMany({ seq: run.seq });
    }
  }
}

/**
 * Мапит имя suite на аргументы Playwright.
 *
 * Именованные суиты (`daily`, `smoke`, `regression`, …) резолвятся через
 * `catalog.json`: выбираются файлы спеков сценариев, состоящих в суите
 * (источник истины — «головы» тестов, а не теги в заголовках).
 *
 * @param suite   Имя суиты | имя проекта | путь `tests/...` | grep-паттерн.
 * @param catalog Содержимое catalog.json (или null, если недоступен).
 */
export function suiteArgs(
  suite: string,
  catalog: {
    scenarios?: {
      id: string;
      suites?: string[];
      kind?: string;
      sourceFile?: string;
    }[];
    suites?: Record<string, string[]>;
  } | null = null,
): string[] {
  switch (suite) {
    case "all":
      return [];
    case "web-guest":
    case "web-auth":
    case "admin":
    case "telegram":
      return ["--project", suite];
  }
  // Именованная суита из каталога → список файлов спеков.
  if (catalog?.suites?.[suite]) {
    const files = new Set<string>();
    for (const s of catalog.scenarios ?? []) {
      if (s.kind !== "manual" && s.suites?.includes(suite) && s.sourceFile) {
        files.add(s.sourceFile);
      }
    }
    if (files.size > 0) return [...files].sort();
  }
  // Фолбэк: путь или grep-паттерн.
  return suite.startsWith("tests/") ? [suite] : ["--grep", suite];
}

/** Одна стадия исполнения прогона. */
export interface RunStage {
  args: string[];
  /** Число воркеров Playwright для стадии. */
  workers: number;
  /** Доп. env для этой стадии (напр. QA_CUSTOM_SCENARIOS_FILE). */
  env?: Record<string, string>;
  /** Trusted runtime backing this stage. */
  runtime?: "core" | "maracuya" | "source";
  /** Exact immutable source for a generic imported-pack runtime. */
  source?: { id: string; version: string };
}

/** Full Maracuya acceptance runtime: nine projects, never provisioning setup. */
export function maracuyaAllStages(): RunStage[] {
  return [
    {
      args: [
        "--project=unit",
        "--project=web-guest",
        "--project=admin",
        "--project=telegram",
      ],
      workers: 4,
      runtime: "maracuya",
    },
    {
      args: [
        "--project=web-auth",
        "--project=web-free",
        "--project=web-air",
        "--project=web-plus",
        "--project=web-pro",
      ],
      workers: 1,
      runtime: "maracuya",
    },
  ];
}

/** Resolve a Maracuya suite/project without falling back to a misleading grep. */
export function maracuyaSuiteStages(
  suite: string,
  catalog: Parameters<typeof suiteStages>[1] = null,
): RunStage[] {
  if (suite === "all") return maracuyaAllStages();
  const projects = new Set([
    "unit",
    "web-guest",
    "web-auth",
    "web-free",
    "web-air",
    "web-plus",
    "web-pro",
    "admin",
    "telegram",
  ]);
  if (projects.has(suite)) {
    return [
      {
        args: ["--project", suite],
        workers: /^(web-auth|web-(free|air|plus|pro))$/.test(suite) ? 1 : 4,
        runtime: "maracuya",
      },
    ];
  }
  // `daily` / `smoke` / `regression` are legacy catalog groups, not suites of
  // immutable v20. File/test selection must go through the immutable inventory
  // API so no raw source path or grep can accidentally select a different test.
  throw new Error(
    `Набор «${suite}» не определён в подключённом Maracuya pack. Выбери «all», Playwright-проект или точный элемент immutable inventory.`,
  );
}

/**
 * Upstream Maracuya v20 performs its own fresh login and does not consume the
 * platform's QA_AUTH_STORAGE_STATE. Map the explicitly selected Vault user to
 * its supported email input, without exposing a password or session contents.
 */
export function maracuyaAccountEnv(
  run: Pick<RunDoc, "accountId" | "accountRole">,
  session: { source: "vault" | "disk" | "guest" },
): Record<string, string> {
  if (
    run.accountRole !== "user" ||
    session.source !== "vault" ||
    !run.accountId
  ) {
    return {};
  }
  return { E2E_USER_EMAIL: run.accountId };
}

/**
 * Разбивает suite на стадии исполнения.
 *
 * Авторизованные спеки (`tests/web/auth/**` / проект web-auth) делят ОДИН
 * тестовый аккаунт: параллелизм между ними даёт ложные падения (толкаются в
 * сайдбаре/чатах). Поэтому: гостевые проекты — стадия с workers=4, авторизованные
 * — отдельная стадия с workers=1.
 *
 * @param suite   Имя суиты (см. {@link suiteArgs}).
 * @param catalog Содержимое catalog.json или null.
 */
export function suiteStages(
  suite: string,
  catalog: Parameters<typeof suiteArgs>[1] = null,
): RunStage[] {
  if (suite === "all") {
    return [
      {
        args: ["--project=web-guest", "--project=admin", "--project=telegram"],
        workers: 4,
      },
      { args: ["--project=web-auth"], workers: 1 },
    ];
  }
  if (suite === "web-auth") return [{ args: ["--project", suite], workers: 1 }];

  const resolved = suiteArgs(suite, catalog);
  // Резолв в список файлов → делим на гостевую и авторизованную стадии.
  if (resolved.length > 0 && resolved.every((a) => a.startsWith("tests/"))) {
    const authed = resolved.filter((f) => f.startsWith("tests/web/auth/"));
    const guest = resolved.filter((f) => !f.startsWith("tests/web/auth/"));
    const stages: RunStage[] = [];
    if (guest.length > 0) stages.push({ args: guest, workers: 4 });
    if (authed.length > 0)
      stages.push({ args: [...authed, "--project=web-auth"], workers: 1 });
    return stages;
  }
  // Проект/grep/путь — одна стадия с умеренным параллелизмом.
  return [{ args: resolved, workers: 4 }];
}

/**
 * Резолвит явный список id сценариев в стадии исполнения.
 *
 * Для каждого id берётся `sourceFile` из каталога (только автотесты,
 * `kind != manual`). Файлы уникализируются и делятся на стадии по тому же
 * правилу, что и {@link suiteStages}: `tests/web/auth/**` → отдельная стадия
 * workers=1 c `--project=web-auth`, остальное → workers=4.
 *
 * Id, для которых не нашлось файла (отсутствуют в каталоге, ручные или без
 * sourceFile), возвращаются в `unknownIds` — вызывающий решает, падать или нет.
 *
 * Кастомные сценарии (id `custom.*`) не имеют sourceFile в catalog.json (они
 * живут в Mongo) — их id складываются в отдельный `customIds`; их исполнение
 * (выгрузка в файл + generic-спека) выполняет claimAndRun.
 *
 * @param scenarioIds Список id сценариев.
 * @param catalog     Содержимое catalog.json или null.
 * @returns Стадии + нерезолвленные id + id кастомных сценариев.
 */
export function scenarioStages(
  scenarioIds: string[],
  catalog: Parameters<typeof suiteArgs>[1] = null,
): { stages: RunStage[]; unknownIds: string[]; customIds: string[] } {
  const byId = new Map(
    (catalog?.scenarios ?? []).map((s) => [s.id, s] as const),
  );
  const files = new Set<string>();
  const unknownIds: string[] = [];
  const customIds: string[] = [];
  for (const id of scenarioIds) {
    if (id.startsWith("custom.")) {
      customIds.push(id);
      continue;
    }
    const s = byId.get(id);
    if (!s || s.kind === "manual" || !s.sourceFile) {
      unknownIds.push(id);
      continue;
    }
    files.add(s.sourceFile);
  }
  const all = [...files].sort();
  const authed = all.filter((f) => f.startsWith("tests/web/auth/"));
  const guest = all.filter((f) => !f.startsWith("tests/web/auth/"));
  const stages: RunStage[] = [];
  if (guest.length > 0) stages.push({ args: guest, workers: 4 });
  if (authed.length > 0)
    stages.push({ args: [...authed, "--project=web-auth"], workers: 1 });
  return { stages, unknownIds, customIds };
}

/**
 * Схлопывает стадии прогона в одну (для live-режима: одна наблюдаемая
 * сессия без параллельного дробления на guest/auth стадии, см. claimAndRun).
 *
 * Аргументы всех стадий объединяются в один вызов `npx playwright test`,
 * workers=1. Любой флаг `--project=...` (сегодня это `--project=web-auth`,
 * который auth-стадия добавляет для параллельного прогона), при смешении с
 * файловыми аргументами гостевой стадии убирается: иначе он ограничил бы
 * весь вызов только одним проектом, и остальные спек-файлы не выполнились бы
 * вовсе. Убирать флаг безопасно — Playwright и так резолвит спеки в свой
 * проект по testDir/testIgnore (см. packages/e2e/playwright.config.ts),
 * явный флаг был лишь доп. ограничением для параллельной стадии. Если
 * смешения с файловыми аргументами нет (суита резолвится в чистые --project
 * флаги, напр. suite "all"/"web-auth") — аргументы сохраняются как есть
 * (несколько --project флагов комбинируются штатно).
 *
 * @param stages Обычные (не-live) стадии прогона.
 * @returns Единственная стадия с workers=1.
 */
export function collapseToLiveStage(stages: RunStage[]): RunStage {
  const merged: string[] = [];
  const env: Record<string, string> = {};
  for (const stage of stages) {
    merged.push(...stage.args);
    Object.assign(env, stage.env ?? {});
  }
  const hasFileArgs = merged.some((a) => !a.startsWith("--"));
  // Фильтруем по префиксу --project=, а не по точному совпадению со
  // "--project=web-auth": это же ограждает от любого будущего --project=
  // при смешении с файловыми путями (сегодня стадии добавляют ровно этот
  // флаг, но полагаться на точный литерал — хрупко).
  const args = hasFileArgs
    ? merged.filter((a) => !a.startsWith("--project="))
    : merged;
  const runtime = stages[0]?.runtime;
  const source = stages[0]?.source;
  if (
    stages.some(
      (stage) =>
        stage.runtime !== runtime ||
        stage.source?.id !== source?.id ||
        stage.source?.version !== source?.version,
    )
  ) {
    throw new Error("live run cannot mix test-pack runtimes");
  }
  return {
    args,
    workers: 1,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(runtime ? { runtime } : {}),
    ...(source ? { source } : {}),
  };
}

/** Относительный путь спеки кастомных сценариев (резолвится в проект custom-auth). */
export const CUSTOM_SCENARIOS_SPEC =
  "tests/web/custom/custom-scenarios.spec.ts";

/** Имя проекта Playwright для авторизованного прогона кастомных сценариев. */
export const CUSTOM_AUTH_PROJECT = "custom-auth";

/**
 * Собирает стадию исполнения кастомных сценариев (generic-спека).
 *
 * Гоняется в проекте `custom-auth`, чей storageState выбирается по
 * `QA_CUSTOM_STORAGE_STATE`: explicitly selected Vault state or an empty
 * anonymous context. Product global setup and dotenv loading are disabled.
 * `workers=1` keeps the selected account serial.
 *
 * Флаг `--project=custom-auth` избыточен для резолва (спека матчится только
 * этим проектом — гостевые web-проекты исключают каталог custom, см.
 * WEB_TEST_IGNORE в конфиге), но оставлен явным для не-live прогонов. В
 * live-режиме его срезает {@link collapseToLiveStage} — это безопасно: спека
 * всё равно резолвится ровно в custom-auth по testDir.
 *
 * @param scenariosFile    Путь к выгруженному JSON кастомных сценариев.
 * @param storageStatePath Exact selected-account storageState path, or null.
 * @returns Стадия прогона.
 */
export function buildCustomStage(
  scenariosFile: string,
  storageStatePath: string | null,
  testAssetsManifest?: string,
  testAssetsRoot?: string,
  authMode: "login" | "guest" = storageStatePath ? "login" : "guest",
): RunStage {
  if (authMode === "login" && !storageStatePath) {
    throw new Error(
      "Для custom login запуска нужен точный storageState выбранного аккаунта",
    );
  }
  return {
    args: [CUSTOM_SCENARIOS_SPEC, `--project=${CUSTOM_AUTH_PROJECT}`],
    workers: 1,
    runtime: "core",
    env: {
      QA_CUSTOM_SCENARIOS_FILE: scenariosFile,
      // Generic scenarios do not authorize product bootstrap/login/seeding.
      QA_CUSTOM_ONLY: "1",
      QA_LOAD_ENV: "0",
      QA_CUSTOM_AUTH_MODE: authMode,
      // Empty is an explicit anonymous state, never an omitted override that
      // could inherit captured user.json or an ambient account path.
      QA_CUSTOM_STORAGE_STATE: authMode === "login" ? storageStatePath! : "",
      ...(testAssetsManifest && testAssetsRoot
        ? {
            QA_TEST_ASSETS_MANIFEST: testAssetsManifest,
            QA_TEST_ASSETS_ROOT: testAssetsRoot,
          }
        : {}),
    },
  };
}

/**
 * Разбирает JSON-репорт Playwright в компактную сводку.
 *
 * @param jsonPath      Путь к results-N.json.
 * @param artifactsRoot Корень artifactsDir — пути медиа-артефактов делаются
 *                      относительными к нему (их раздаёт статика /artifacts).
 */
async function parseResults(
  jsonPath: string,
  artifactsRoot: string,
): Promise<{ stats: RunDoc["stats"] | null; perTest: RunTestResult[] }> {
  try {
    const raw = JSON.parse(await readFile(jsonPath, "utf8")) as {
      suites?: unknown[];
      stats?: {
        expected?: number;
        unexpected?: number;
        skipped?: number;
        flaky?: number;
      };
    };
    const perTest: RunTestResult[] = [];

    interface PwAttachment {
      name?: string;
      contentType?: string;
      path?: string;
    }
    interface PwTest {
      projectName?: string;
      status?: string;
      results?: {
        duration?: number;
        error?: { message?: string };
        attachments?: PwAttachment[];
      }[];
      annotations?: { type?: string; description?: string }[];
    }
    interface PwSpec {
      title?: string;
      tests?: PwTest[];
    }
    interface PwSuite {
      suites?: PwSuite[];
      specs?: PwSpec[];
    }

    const walk = (s: PwSuite): void => {
      for (const spec of s.specs ?? []) {
        for (const t of spec.tests ?? []) {
          const scenario = t.annotations?.find(
            (a) => a.type === "scenario-id",
          )?.description;
          const result = t.results?.[t.results.length - 1];
          // JSON-репортер Playwright кодирует вердикты как expected/unexpected —
          // нормализуем в человекочитаемые passed/failed.
          const rawStatus = t.status ?? "skipped";
          const status: RunTestResult["status"] =
            rawStatus === "expected"
              ? "passed"
              : rawStatus === "unexpected"
                ? "failed"
                : (rawStatus as RunTestResult["status"]);
          const attachments = extractAttachments(
            result?.attachments ?? [],
            artifactsRoot,
          );
          perTest.push({
            scenarioId: scenario,
            title: spec.title ?? "",
            project: t.projectName ?? "",
            status,
            durationMs: result?.duration ?? 0,
            error: result?.error?.message?.slice(0, 500),
            ...(attachments.length > 0 ? { attachments } : {}),
          });
        }
      }
      for (const child of s.suites ?? []) walk(child);
    };
    for (const s of (raw.suites ?? []) as PwSuite[]) walk(s);

    const stats = {
      passed:
        raw.stats?.expected ??
        perTest.filter((t) => t.status === "passed").length,
      failed:
        raw.stats?.unexpected ??
        perTest.filter((t) => t.status === "failed").length,
      skipped:
        raw.stats?.skipped ??
        perTest.filter((t) => t.status === "skipped").length,
      flaky: raw.stats?.flaky ?? 0,
    };
    return { stats, perTest };
  } catch {
    return { stats: null, perTest: [] };
  }
}

/**
 * Классифицирует и релятивизирует медиа-артефакты Playwright.
 *
 * Оставляет только video/screenshot/trace с путём на диске под artifactsRoot;
 * путь делается относительным (для раздачи статикой /artifacts?token=…).
 * Артефакты вне artifactsRoot (относительный путь начинается с `..`) отбрасываем.
 *
 * @param attachments  Массив attachments из результата теста.
 * @param artifactsRoot Корень artifactsDir.
 * @returns Классифицированные артефакты (без дублей одного вида пути).
 */
export function extractAttachments(
  attachments: { name?: string; contentType?: string; path?: string }[],
  artifactsRoot: string,
): RunTestAttachment[] {
  const out: RunTestAttachment[] = [];
  const seen = new Set<string>();
  for (const att of attachments) {
    if (!att.path) continue;
    const ct = att.contentType ?? "";
    const name = att.name ?? "";
    let kind: RunTestAttachment["kind"] | null = null;
    if (name === "video" || ct.startsWith("video/")) kind = "video";
    else if (name === "trace" || att.path.endsWith("trace.zip")) kind = "trace";
    else if (name === "screenshot" || ct.startsWith("image/"))
      kind = "screenshot";
    if (!kind) continue;
    const rel = relative(artifactsRoot, att.path);
    if (rel.startsWith("..")) continue;
    if (seen.has(rel)) continue;
    seen.add(rel);
    out.push({ kind, path: rel });
  }
  return out;
}

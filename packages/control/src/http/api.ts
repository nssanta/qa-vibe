import { Router, json } from "express";
import { access, constants as fsConstants, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type {
  AiDiagnosisDoc,
  CustomScenarioDoc,
  HitlKind,
  KnownIssueDoc,
  RunBrowserState,
  RunDoc,
  RunEventLogType,
  VaultAuthMethod,
  VaultOAuthProvider,
  VaultPlan,
  VaultRole,
} from "../store/types.js";
import { gatewayTargetFromActiveProject } from "../vault/gatewayTarget.js";
import {
  buildGatewayCookieHeader,
  probeSessionAlive,
} from "../vault/gatewayProbe.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
  getActiveProjectDoc,
  isDuplicateKeyError,
} from "../store/projects.js";
import { resolveLogSource } from "../observability/resolveLogSource.js";
import { applyRunEvents, parseRunEvents } from "../runner/events.js";
import { diffRuns } from "../analytics/diff.js";
import { computeFlaky } from "../analytics/flaky.js";
import { testKey } from "../analytics/key.js";
import {
  COMPLETED_STATUSES,
  findPrevRun,
  runProjectScopeFilter,
} from "../analytics/prevRun.js";
import type { LiveHub } from "../live/hub.js";
import { parseLiveFrame, parseLiveInput } from "../live/hub.js";
import { log } from "../log.js";
import {
  CustomScenarioInputSchema,
  StepsSchema,
  TestPackInventorySchema,
  listTestPacks,
  resolveTestPack,
} from "@qa/catalog";
import { readVerifiedTestPackInventory } from "../testPacks/inventory.js";
import {
  packSelectionStages,
  parsePackSelection,
  recommendedExcludedTestIds,
} from "../runner/packSelection.js";
import type { LlmClient } from "../llm/client.js";
import { LlmError } from "../llm/client.js";
import { DraftError, draftScenario, editScenario } from "../llm/draft.js";
import { allStepTemplates } from "../llm/stepVocabulary.js";
import { diagnoseTest } from "../llm/diagnose.js";
import { buildDiagnoseContext } from "../llm/diagnoseContext.js";
import type { WebFetchClient } from "../llm/webFetch.js";
import { UNCONFIGURED_WEB_FETCH } from "../llm/webFetch.js";
import { schedulesRouter } from "./routes/schedules.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { accountsRouter } from "./routes/accounts.js";
import { accountGroupsRouter } from "./routes/accountGroups.js";
import { catalogGroupsRouter } from "./routes/catalogGroups.js";
import { scenarioGroupsRouter } from "./routes/scenarioGroups.js";
import { browserProfilesRouter } from "./routes/browserProfiles.js";
import { visualRouter } from "./routes/visual.js";
import { scenarioTemplatesRouter } from "./routes/scenarioTemplates.js";
import { aiAgentRouter } from "./routes/aiAgent.js";
import { projectsRouter } from "./routes/projects.js";
import { testAssetsRouter } from "./routes/testAssets.js";
import {
  ensureScenarioAssetsAvailable,
  pinScenarioAssets,
} from "../testAssets/library.js";
import type { TestAssetGenerator } from "../testAssets/generator.js";
import type { ScheduleManager } from "../schedules/manager.js";
import type { LlmSettingsStore } from "../llm/settings.js";
import { llmSettingsRouter } from "./routes/llmSettings.js";

/** Допустимые виды HITL-запросов (валидация тела POST /hitl). */
const HITL_KINDS: readonly HitlKind[] = [
  "otp-email",
  "otp-sms",
  "confirm",
  "credential",
  "manual-check",
];

/** Допустимые роли аккаунтов (валидация тела PUT /vault/accounts). */
const VAULT_ROLES: readonly VaultRole[] = ["user", "admin"];

type FeatureAwareLlmClient = LlmClient & {
  forFeature?: (feature: "draft" | "agent" | "diagnose") => LlmClient;
};

function llmForFeature(
  llm: LlmClient | undefined,
  feature: "draft" | "agent" | "diagnose",
): LlmClient | undefined {
  return (
    (llm as FeatureAwareLlmClient | undefined)?.forFeature?.(feature) ?? llm
  );
}

/** Пауза (для внутреннего цикла лонг-полла). */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Id черновиков ИИ-агента сборки сценариев (`custom.ai-agent-<sessionId>`,
 * см. llm/agentLoop.ts) — dry-run черновик на сессию, НЕ предназначен для
 * показа пользователю в каталоге/списке кастомных сценариев (см. код-ревью
 * FIX2, MEDIUM). Сам документ остаётся в БД (нужен для dry-run внутри
 * сессии агента) — фильтр применяется только к ВЫДАЧЕ листингов.
 */
const AI_AGENT_DRAFT_ID_RE = /^custom\.ai-agent-/;

/** Предикат «НЕ черновик ИИ-агента» — фильтр листингов `/catalog` и `/custom-scenarios`. */
function isNotAiAgentDraft(doc: { id: string }): boolean {
  return !AI_AGENT_DRAFT_ID_RE.test(doc.id);
}

/** Каналы браузерной наблюдаемости, по которым можно фильтровать GET /runs/:seq/events. */
const EVENT_CHANNEL_TYPES: readonly RunEventLogType[] = [
  "console",
  "network",
  "sse",
];

/** Типы журнала шагов теста — объединяются каналом `channel=step` (см. выше). */
const STEP_CHANNEL_TYPES: readonly RunEventLogType[] = [
  "test-begin",
  "test-end",
  "step-end",
];

/** Одна запись журнала run_events в HTTP-ответе (см. fetchEventLogPage). */
interface RunEventLogEntry {
  id: string;
  ts: Date;
  type: RunEventLogType;
  payload: Record<string, unknown>;
}

/** Страница журнала run_events (см. GET /runs/:seq/log и /runs/:seq/events). */
interface RunEventLogPage {
  events: RunEventLogEntry[];
  nextAfter: string | null;
  hasMore: boolean;
}

/**
 * Общая постраничная выборка журнала run_events («после этого id», по
 * возрастанию `_id` — порядок вставки совпадает с хронологией применения
 * событий). Используется и GET /runs/:seq/log (весь журнал, без изменений —
 * обратная совместимость), и GET /runs/:seq/events (тот же журнал плюс
 * фильтр по каналу браузерной наблюдаемости/шагов).
 *
 * @param store       Стор Mongo.
 * @param seq         Номер прогона.
 * @param limit       Лимит записей на страницу (уже клампнутый вызывающим).
 * @param after       Курсор — id последней записи предыдущей страницы (без него — с начала).
 * @param extraFilter Доп. условия фильтра (channel/onlyErrors) поверх seq/after.
 * @returns Страница журнала: events + nextAfter (курсор для следующей страницы) + hasMore.
 */
async function fetchEventLogPage(
  store: Store,
  seq: number,
  limit: number,
  after: string | undefined,
  extraFilter: Record<string, unknown> = {},
): Promise<RunEventLogPage> {
  const filter: Record<string, unknown> = { seq, ...extraFilter };
  if (after !== undefined) filter._id = { $gt: new ObjectId(after) };
  const docs = await store.runEvents
    .find(filter)
    .sort({ _id: 1 })
    .limit(limit)
    .toArray();
  const events: RunEventLogEntry[] = docs.map((d) => ({
    id: String(d._id),
    ts: d.ts,
    type: d.type,
    payload: d.payload,
  }));
  const last = events[events.length - 1];
  return {
    events,
    nextAfter: last ? last.id : (after ?? null),
    hasMore: events.length === limit,
  };
}

/**
 * REST API `/api/v1/qa` — единый контракт для веб-панели и Telegram-бота.
 *
 * Каталог отдаётся как «код (catalog.json) + overrides из Mongo поверх»:
 * панель правит только overrides (enable/quarantine/note), структура — в git.
 */
export function apiRouter(deps: {
  store: Store;
  runner: Runner;
  catalogPath: string;
  /** Repository root containing immutable pack runtime and inventory files. */
  testPackRoot?: string;
  hitl: HitlBroker;
  vault: Vault;
  /** Реестр живых кадров прогонов (CDP screencast, вариант A). */
  live: LiveHub;
  /** LLM-клиент для ai/* ручек (undefined = LLM-фичи выключены → 503). */
  llm?: LlmClient;
  /** Центральное хранилище подключений/моделей для «Настроек LLM». */
  llmSettings?: LlmSettingsStore;
  /** «Зрение» ИИ-агента сборки сценариев (web-search-engine); undefined = тул web_fetch недоступен. */
  webFetch?: WebFetchClient;
  /** Таймаут поллинга dry_run-прогона ИИ-агента, мс (см. config.ts). */
  agentDryRunTimeoutMs?: number;
  /** Persistent project-scoped binary test-data library. */
  testAssetsDir?: string;
  testAssetMaxBytes?: number;
  testAssetProjectMaxBytes?: number;
  testAssetGenerator?: TestAssetGenerator;
  /** Менеджер cron-расписаний (для перерегистрации при CRUD /schedules). */
  scheduleManager?: ScheduleManager;
  /** Реализация fetch для серверного пробинга сессии (тесты — стаб; default — глобальный fetch). */
  fetchImpl?: typeof fetch;
}): Router {
  const r = Router();
  /**
   * Resolves only a pack explicitly enabled by the active project.  The old
   * unscoped inventory route remains read-only compatibility for existing
   * run details; new execution routes must go through this gate.
   */
  const activePackRef = async (id: string, version?: string) => {
    const project = await getActiveProjectDoc(deps.store);
    const ref = (project.packRefs ?? []).find(
      (candidate) =>
        candidate.id === id &&
        (version === undefined || candidate.version === version),
    );
    if (!ref) {
      throw new Error("этот test pack не подключён к активному проекту");
    }
    return { project, ref };
  };
  const activePackInventory = async (id: string, version?: string) => {
    if (!deps.testPackRoot) {
      throw new Error("test pack inventory root не настроен");
    }
    const { project, ref } = await activePackRef(id, version);
    const loaded = await readVerifiedTestPackInventory({
      root: deps.testPackRoot,
      id: ref.id,
      version: ref.version,
    });
    return { project, ref, ...loaded };
  };
  const scopedRun = async (seq: number): Promise<RunDoc | null> => {
    const scope = await activeProjectListFilter(deps.store);
    return deps.store.runs.findOne({ seq, ...scope });
  };
  r.use(json({ limit: "2mb" }));
  if (deps.llmSettings)
    r.use(llmSettingsRouter({ settings: deps.llmSettings }));

  r.get("/version", (_req, res) => {
    res.json({
      sha: process.env.QA_BUILD_SHA?.trim() || "unknown",
      builtAt: process.env.QA_BUILD_TIME?.trim() || "unknown",
      node: process.version,
    });
  });

  r.get("/ready", async (_req, res) => {
    const checks: Record<
      string,
      { ok: boolean; blocking: boolean; detail: string }
    > = {};
    try {
      if (!deps.store.settings) throw new Error("settings collection missing");
      await deps.store.settings.findOne({ key: "active_project" });
      checks.mongo = { ok: true, blocking: true, detail: "read ok" };
    } catch (error) {
      checks.mongo = {
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const setting = await deps.store.settings.findOne({ _id: "active" });
      const project =
        setting?.projectId && ObjectId.isValid(setting.projectId)
          ? await deps.store.projects.findOne({
              _id: new ObjectId(setting.projectId),
            })
          : await deps.store.projects.findOne({ isDefault: true });
      if (!project) throw new Error("active/default project is missing");
      const target = project.targets.find(
        (candidate) => candidate.id === project.activeTargetId,
      );
      let valid = false;
      if (target) {
        const url = new URL(target.webUrl);
        valid = url.protocol === "http:" || url.protocol === "https:";
      }
      checks.projectTarget = {
        ok: valid,
        blocking: true,
        detail: valid
          ? `${target?.env}: ${target?.webUrl}`
          : "active target with http(s) webUrl is required",
      };
    } catch (error) {
      checks.projectTarget = {
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const project = await getActiveProjectDoc(deps.store);
      if (!project) throw new Error("active/default project is missing");
      const runtime = await deps.runner.validatePackRuntimes(
        project.packRefs?.length
          ? project.packRefs
          : [{ id: "generic-web", version: "1" }],
      );
      checks.packRuntime = {
        ok: runtime.ok,
        blocking: true,
        detail: runtime.detail,
      };
    } catch (error) {
      checks.packRuntime = {
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const { chromium } = await import("playwright");
      await access(chromium.executablePath(), fsConstants.X_OK);
      checks.browser = {
        ok: true,
        blocking: true,
        detail: "chromium executable available",
      };
    } catch (error) {
      checks.browser = {
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      if (!deps.llm || !deps.llmSettings)
        throw new Error("LLM routing is not configured");
      const [connections, policies] = await Promise.all([
        deps.llmSettings.listConnections(),
        deps.llmSettings.listPolicies(),
      ]);
      const enabled = new Set(
        connections
          .filter((connection) => connection.enabled)
          .map((connection) => connection.id),
      );
      const missing = (["draft", "agent", "diagnose"] as const).filter(
        (feature) =>
          !policies.some(
            (policy) =>
              policy.tier === "standard" &&
              (policy.feature === feature || policy.feature === "default") &&
              policy.routes.some(
                (route) =>
                  enabled.has(route.connectionId) &&
                  route.modelId.trim() !== "",
              ),
          ),
      );
      if (missing.length > 0)
        throw new Error(`missing effective routes: ${missing.join(", ")}`);
      checks.llm = {
        ok: true,
        blocking: true,
        detail:
          "draft/agent/diagnose routes and decryptable keys are configured; provider is not probed",
      };
    } catch (error) {
      checks.llm = {
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    const vault =
      typeof deps.vault.readiness === "function"
        ? deps.vault.readiness()
        : { encrypted: false, mode: "plaintext-local" as const };
    checks.vault = {
      ok: vault.encrypted,
      blocking: false,
      detail: vault.mode,
    };
    const ok = Object.values(checks).every(
      (check) => !check.blocking || check.ok,
    );
    res
      .status(ok ? 200 : 503)
      .set("cache-control", "no-store")
      .json({
        ok,
        kind: "structural",
        liveProviderProbe: false,
        checks,
      });
  });

  r.get("/test-packs", async (_req, res) => {
    const project =
      deps.store.projects && deps.store.settings
        ? await getActiveProjectDoc(deps.store)
        : null;
    const activeRefs = project?.packRefs ?? [
      { id: "generic-web", version: "1" },
    ];
    res.json({
      activeProjectId: project?._id ? String(project._id) : null,
      activeRefs,
      packs: listTestPacks().map((pack) => ({
        ...pack,
        active: activeRefs.some(
          (ref) =>
            ref.id === pack.id &&
            (!ref.version || ref.version === pack.version),
        ),
      })),
    });
  });

  r.get("/test-packs/:id/inventory", async (req, res) => {
    try {
      const pack = resolveTestPack({
        id: req.params.id,
        ...(typeof req.query.version === "string"
          ? { version: req.query.version }
          : {}),
      });
      if (!pack.runtime?.inventoryPath || !deps.testPackRoot) {
        res.status(404).json({ error: "inventory для этого pack недоступен" });
        return;
      }
      const root = resolve(deps.testPackRoot);
      const inventoryPath = resolve(root, pack.runtime.inventoryPath);
      if (inventoryPath !== root && !inventoryPath.startsWith(`${root}/`)) {
        res.status(400).json({ error: "небезопасный путь inventory" });
        return;
      }
      const inventory = TestPackInventorySchema.parse(
        JSON.parse(await readFile(inventoryPath, "utf8")),
      );
      if (
        inventory.pack.id !== pack.id ||
        inventory.pack.version !== pack.version ||
        inventory.source.checksum !== pack.source?.checksum
      ) {
        res.status(409).json({ error: "inventory не соответствует manifest" });
        return;
      }
      res.json(inventory);
    } catch (error) {
      res.status(404).json({ error: String(error) });
    }
  });

  /**
   * Active-project view of one enabled immutable pack.  New clients use this
   * endpoint instead of treating any installed historical pack as runnable.
   */
  r.get("/projects/active/test-packs/:id/inventory", async (req, res) => {
    try {
      const version =
        typeof req.query.version === "string" ? req.query.version : undefined;
      const { project, ref } = await activePackRef(req.params.id, version);
      const manifest = resolveTestPack({ id: ref.id, version: ref.version });
      // A capability/template pack is deliberately non-runnable. Returning an
      // explicit success makes the library and dashboard distinguish that from
      // a broken or unconnected pack, without emitting an expected 404 in the
      // browser console.
      if (!manifest.runtime?.inventoryPath) {
        res.json({
          kind: "templates",
          projectId: String(project._id),
          ref: { id: ref.id, version: ref.version },
          pack: {
            id: manifest.id,
            version: manifest.version,
            title: manifest.title,
          },
        });
        return;
      }
      const { pack, inventory } = await activePackInventory(
        req.params.id,
        version,
      );
      res.json({
        kind: "runnable",
        projectId: String(project._id),
        ref: { id: ref.id, version: ref.version },
        pack: {
          id: pack.id,
          version: pack.version,
          title: pack.title,
          knownProductGaps: pack.knownProductGaps ?? [],
          heavyFixtures: pack.heavyFixtures ?? [],
        },
        inventory,
      });
    } catch (error) {
      res.status(404).json({ error: String(error) });
    }
  });

  /**
   * Queues a selection resolved exclusively from immutable inventory.
   *
   * Unlike POST /runs this route intentionally accepts neither `suite` nor
   * arbitrary Playwright args.  Exact item resolution is validated here and
   * revalidated by Runner immediately before execution.
   */
  r.post("/projects/active/test-packs/:id/runs", async (req, res) => {
    const body = req.body as {
      version?: unknown;
      selection?: unknown;
      env?: unknown;
      platforms?: unknown;
      actor?: unknown;
      live?: unknown;
      accountId?: unknown;
      role?: unknown;
      sessionName?: unknown;
      browserState?: RunBrowserState;
      browserProfile?: unknown;
      safetyMode?: unknown;
      targetId?: unknown;
      suite?: unknown;
      scenarios?: unknown;
    };
    if (typeof body.env !== "string" || body.env.trim() === "") {
      res.status(400).json({ error: "env обязателен" });
      return;
    }
    if (body.suite !== undefined || body.scenarios !== undefined) {
      res.status(400).json({
        error: "точный запуск pack не принимает suite или scenarios",
      });
      return;
    }
    const selection = parsePackSelection(body.selection);
    if (!selection) {
      res.status(400).json({
        error:
          "selection обязателен: recommended, all, project, file или test из immutable inventory",
      });
      return;
    }
    if (
      body.role !== undefined &&
      (typeof body.role !== "string" ||
        !VAULT_ROLES.includes(body.role as VaultRole))
    ) {
      res.status(400).json({ error: "role должен быть user или admin" });
      return;
    }
    try {
      const { ref, pack, inventory } = await activePackInventory(
        req.params.id,
        typeof body.version === "string" ? body.version : undefined,
      );
      // Return a client error before queueing if the exact id/file/project is
      // absent. Runner repeats this verification for queued data.
      const recommended =
        selection.kind === "recommended"
          ? {
              excludeTestIds: recommendedExcludedTestIds(inventory, [
                ...(pack.knownProductGaps ?? []),
                ...(pack.heavyFixtures ?? []),
              ]),
            }
          : undefined;
      packSelectionStages(selection, inventory, recommended);
      const run = await deps.runner.enqueue({
        env: body.env.trim(),
        ...(typeof body.platforms === "string"
          ? { platforms: body.platforms }
          : {}),
        ...(typeof body.live === "boolean" ? { live: body.live } : {}),
        ...(typeof body.accountId === "string" && body.accountId.trim()
          ? { accountId: body.accountId.trim() }
          : {}),
        ...(typeof body.role === "string" &&
        VAULT_ROLES.includes(body.role as VaultRole)
          ? { accountRole: body.role as VaultRole }
          : {}),
        ...(typeof body.sessionName === "string"
          ? { sessionName: body.sessionName }
          : {}),
        ...(body.browserState ? { browserState: body.browserState } : {}),
        ...(typeof body.browserProfile === "string" &&
        body.browserProfile.trim()
          ? { browserProfile: body.browserProfile.trim() }
          : {}),
        ...(typeof body.targetId === "string" && body.targetId.trim()
          ? { targetId: body.targetId.trim() }
          : {}),
        ...(body.safetyMode === "confirmed"
          ? { safetyMode: "confirmed" as const }
          : {}),
        packSelection: {
          packId: ref.id,
          packVersion: ref.version,
          selection,
        },
        trigger: {
          type: "api",
          ...(typeof body.actor === "string" && body.actor.trim()
            ? { actor: body.actor.trim() }
            : {}),
        },
      });
      res.status(201).json({
        seq: run.seq,
        status: run.status,
        selection: { packId: ref.id, packVersion: ref.version, ...selection },
      });
    } catch (error) {
      res.status(422).json({ error: String(error) });
    }
  });

  // ── Каталог ────────────────────────────────────────────────────────────────
  r.get("/catalog", async (_req, res) => {
    try {
      const scopeFilter = await activeProjectListFilter(deps.store);
      // Рабочая библиотека содержит только редактируемые тесты QA. Старый
      // Maracuya catalog.json — отдельная legacy-витрина, не immutable pack;
      // его нельзя смешивать с подключённым pack и выдавать за тесты проекта.
      const custom = await deps.store.customScenarios
        .find({ archived: false, ...scopeFilter })
        .toArray();
      // Черновики ИИ-агента (custom.ai-agent-<sessionId>) в каталоге не
      // показываем — см. AI_AGENT_DRAFT_ID_RE / код-ревью FIX2.
      const customScenarios = custom.filter(isNotAiAgentDraft).map((c) => ({
        id: c.id,
        title: c.title,
        ...(c.description ? { description: c.description } : {}),
        kind: "custom" as const,
        suites: c.suites,
        platforms: [] as string[],
        requires: [] as string[],
        checks: c.steps.map((step, i) => ({
          text: `шаг ${i + 1}: ${step.type}`,
        })),
        steps: c.steps,
        version: c.version,
        override: null,
      }));
      res.json({ scenarios: customScenarios });
    } catch (err) {
      res.status(500).json({ error: `catalog read failed: ${String(err)}` });
    }
  });

  r.put("/catalog/:scenarioId/override", async (req, res) => {
    const { scenarioId } = req.params;
    if (!scenarioId.startsWith("custom.")) {
      res.status(422).json({
        error:
          "Настройки запуска применяются только к своим тестам. Тест подключённого pack запускается через его immutable inventory.",
      });
      return;
    }
    const { enabled, quarantined, note, updatedBy } = req.body as {
      enabled?: boolean;
      quarantined?: boolean;
      note?: string;
      updatedBy?: string;
    };
    const projectStamp = await activeProjectStamp(deps.store);
    await deps.store.overrides.updateOne(
      { scenarioId, ...projectStamp },
      {
        $set: {
          enabled,
          quarantined,
          note,
          updatedBy,
          updatedAt: new Date(),
          ...projectStamp,
        },
      },
      { upsert: true },
    );
    res.json({ ok: true });
  });

  // ── Кастомные сценарии (создание тестов без кода) ───────────────────────────
  r.get("/custom-scenarios", async (req, res) => {
    // По умолчанию — только активные; ?archived=true добавляет архивные.
    const archivedFilter =
      req.query.archived === "true" ? {} : { archived: false };
    // Скоуп по активному проекту (доки без projectId — старые данные — видны
    // под ДЕФОЛТНЫМ проектом, см. store/projects.ts).
    const scopeFilter = await activeProjectListFilter(deps.store);
    const scenarios = await deps.store.customScenarios
      .find({ ...archivedFilter, ...scopeFilter })
      .sort({ updatedAt: -1 })
      .toArray();
    // Черновики ИИ-агента (custom.ai-agent-<sessionId>) в списке не
    // показываем — см. AI_AGENT_DRAFT_ID_RE / код-ревью FIX2.
    res.json({ scenarios: scenarios.filter(isNotAiAgentDraft) });
  });

  // Резолв ОДНОГО кастомного сценария (GET/PUT/DELETE/copy по :id) — В СКОУПЕ
  // активного проекта: id (`custom.<slug>`) глобально уникален по всей
  // коллекции (см. uniqueCustomId), поэтому коллизий имени между проектами
  // тут нет — но БЕЗ скоупа GET/PUT/DELETE по известному id могли бы
  // прочитать/изменить/архивировать сценарий другого проекта.
  // Это область данных проекта, а не пользовательская авторизация/RBAC.
  // Легаси-доки без projectId видны/редактируемы под дефолтным проектом
  // (см. store/projects.ts).
  async function scopedCustomScenarioFilter(
    id: string,
  ): Promise<Record<string, unknown>> {
    return { id, ...(await activeProjectListFilter(deps.store)) };
  }

  r.get("/custom-scenarios/:id", async (req, res) => {
    const doc = await deps.store.customScenarios.findOne(
      await scopedCustomScenarioFilter(req.params.id),
    );
    if (!doc) {
      res.status(404).json({ error: "custom scenario not found" });
      return;
    }
    res.json({ scenario: doc });
  });

  r.post("/custom-scenarios", async (req, res) => {
    const parsed = CustomScenarioInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "невалидный сценарий",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      });
      return;
    }
    let assetProjectId: string | undefined;
    if (deps.testAssetsDir) {
      const project = await getActiveProjectDoc(deps.store);
      assetProjectId = String(project._id);
      try {
        await ensureScenarioAssetsAvailable(
          deps.store,
          assetProjectId,
          parsed.data.steps,
        );
      } catch (error) {
        res.status(422).json({
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    const id = await uniqueCustomId(deps.store, parsed.data.title);
    const now = new Date();
    const doc: CustomScenarioDoc = {
      id,
      title: parsed.data.title,
      ...(parsed.data.description
        ? { description: parsed.data.description }
        : {}),
      steps: parsed.data.steps,
      suites: parsed.data.suites,
      envPolicy: parsed.data.envPolicy,
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    await deps.store.customScenarios.insertOne(doc);
    if (assetProjectId) {
      await pinScenarioAssets(deps.store, assetProjectId, parsed.data.steps);
    }
    res.status(201).json({ scenario: doc });
  });

  r.put("/custom-scenarios/:id", async (req, res) => {
    const scoped = await scopedCustomScenarioFilter(req.params.id);
    const existing = await deps.store.customScenarios.findOne(scoped);
    if (!existing) {
      res.status(404).json({ error: "custom scenario not found" });
      return;
    }
    const parsed = CustomScenarioInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "невалидный сценарий",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      });
      return;
    }
    const assetProjectId =
      existing.projectId ??
      (deps.testAssetsDir
        ? String((await getActiveProjectDoc(deps.store))._id)
        : undefined);
    if (deps.testAssetsDir && assetProjectId) {
      try {
        await ensureScenarioAssetsAvailable(
          deps.store,
          assetProjectId,
          parsed.data.steps,
        );
      } catch (error) {
        res.status(422).json({
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    await deps.store.customScenarios.updateOne(scoped, {
      $set: {
        title: parsed.data.title,
        description: parsed.data.description ?? "",
        steps: parsed.data.steps,
        suites: parsed.data.suites,
        envPolicy: parsed.data.envPolicy,
        version: existing.version + 1,
        updatedAt: new Date(),
      },
    });
    if (assetProjectId) {
      await pinScenarioAssets(deps.store, assetProjectId, parsed.data.steps);
    }
    const updated = await deps.store.customScenarios.findOne(scoped);
    res.json({ scenario: updated });
  });

  // Удаление — только архив (archived:true), чтобы не ломать историю прогонов.
  r.delete("/custom-scenarios/:id", async (req, res) => {
    const scoped = await scopedCustomScenarioFilter(req.params.id);
    const result = await deps.store.customScenarios.updateOne(scoped, {
      $set: { archived: true, updatedAt: new Date() },
    });
    res
      .status(result.matchedCount > 0 ? 200 : 404)
      .json({ ok: result.matchedCount > 0, archived: true });
  });

  // Копирование кастомного сценария в ДРУГОЙ проект — «поделиться без общего
  // пула» (решение владельца, задача #33/copy-to-project): id (`custom.<slug>`)
  // глобально уникален по ВСЕЙ коллекции (см. uniqueCustomId) — сценарий не
  // может «принадлежать» двум id сразу, поэтому копия заводится под НОВЫМ id
  // (версия сбрасывается на 1, история версий исходника не переносится).
  r.post("/custom-scenarios/:id/copy", async (req, res) => {
    const { toProjectId } = req.body as { toProjectId?: string };
    if (!toProjectId || !ObjectId.isValid(toProjectId)) {
      res
        .status(400)
        .json({ error: "toProjectId обязателен и должен быть валидным id" });
      return;
    }
    const targetProject = await deps.store.projects.findOne({
      _id: new ObjectId(toProjectId),
    });
    if (!targetProject) {
      res.status(404).json({ error: "целевой проект не найден" });
      return;
    }
    const src = await deps.store.customScenarios.findOne(
      await scopedCustomScenarioFilter(req.params.id),
    );
    if (!src) {
      res.status(404).json({ error: "custom scenario not found" });
      return;
    }
    const newId = await uniqueCustomId(deps.store, src.title);
    const now = new Date();
    const doc: CustomScenarioDoc = {
      id: newId,
      title: src.title,
      ...(src.description ? { description: src.description } : {}),
      steps: src.steps,
      suites: src.suites,
      envPolicy: src.envPolicy,
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      projectId: toProjectId,
    };
    await deps.store.customScenarios.insertOne(doc);
    res.status(201).json({ scenario: doc });
  });

  // ── Прогоны ────────────────────────────────────────────────────────────────
  r.post("/runs", async (req, res) => {
    const {
      suite,
      env,
      platforms,
      scenarios,
      actor,
      live,
      accountId,
      role,
      sessionName,
      browserState,
      browserProfile,
      safetyMode,
      targetId,
    } = req.body as {
      suite?: string;
      env?: string;
      platforms?: string;
      scenarios?: unknown;
      actor?: string;
      live?: boolean;
      accountId?: string;
      /** Роль выбранного аккаунта (маппится в enqueue как accountRole). */
      role?: string;
      /** Имя именованной сессии выбранного аккаунта (см. RunDoc.sessionName). */
      sessionName?: string;
      browserState?: RunBrowserState;
      /**
       * Имя именованного профиля браузера (задача #31, см.
       * BrowserProfileDoc.name) — резолвится и мержится с browserState в
       * Runner.enqueue (профиль — база, явный browserState побеждает поле-в-поле).
       */
      browserProfile?: string;
      safetyMode?: "safe" | "confirmed";
      /** Exact target selected by the panel. Never resolved through active fallback. */
      targetId?: string;
    };
    if (!env) {
      res.status(400).json({ error: "env обязателен" });
      return;
    }
    if (role !== undefined && !VAULT_ROLES.includes(role as VaultRole)) {
      res.status(400).json({ error: "role должен быть user или admin" });
      return;
    }
    // Список сценариев (если задан) должен быть массивом непустых строк.
    const scenarioList = Array.isArray(scenarios)
      ? scenarios.filter(
          (s): s is string => typeof s === "string" && s.trim() !== "",
        )
      : [];
    // Валидно, если задан suite ИЛИ непустой scenarios. Если заданы оба —
    // scenarios приоритетнее (suite игнорируется при резолве стадий).
    if (!suite && scenarioList.length === 0) {
      res
        .status(400)
        .json({ error: "нужен suite или непустой список scenarios" });
      return;
    }
    // An enabled immutable pack is the authoritative scope. Do not let direct
    // /runs queue a legacy suite against a different source tree. Existing run
    // history remains untouched; only new actions are gated.
    if (
      scenarioList.length === 0 &&
      typeof suite === "string" &&
      (deps.store as { projects?: unknown }).projects !== undefined &&
      (deps.store as { settings?: unknown }).settings !== undefined
    ) {
      const activeProject = await getActiveProjectDoc(deps.store);
      const enabledImmutablePack = activeProject.packRefs?.some((ref) => {
        try {
          return resolveTestPack(ref).runtime?.inventoryPath !== undefined;
        } catch {
          // Project migration/repair will surface an unknown ref elsewhere;
          // it must not make the legacy launch guard itself throw a 500.
          return false;
        }
      });
      if (enabledImmutablePack) {
        res.status(422).json({
          error:
            "Набор test pack запускается из «Тесты проекта»: выбери обычный набор, всю группу, файл или один тест. Прямой legacy suite отключён.",
        });
        return;
      }
    }
    if (scenarioList.some((id) => !id.startsWith("custom."))) {
      res.status(422).json({
        error:
          "Сценарии подключённого pack нельзя запускать по legacy id. Открой «Подключённые packs» и выбери точный тест, файл или группу.",
      });
      return;
    }
    const run = await deps.runner.enqueue({
      ...(suite ? { suite } : {}),
      env,
      platforms,
      ...(scenarioList.length > 0 ? { scenarios: scenarioList } : {}),
      ...(typeof live === "boolean" ? { live } : {}),
      ...(accountId ? { accountId } : {}),
      ...(role && VAULT_ROLES.includes(role as VaultRole)
        ? { accountRole: role as VaultRole }
        : {}),
      ...(sessionName !== undefined ? { sessionName } : {}),
      ...(browserState ? { browserState } : {}),
      ...(browserProfile ? { browserProfile } : {}),
      ...(targetId ? { targetId } : {}),
      ...(safetyMode === "confirmed"
        ? { safetyMode: "confirmed" as const }
        : {}),
      trigger: { type: "api", actor },
    });
    res.status(201).json({ seq: run.seq, status: run.status });
  });

  // Внутренний приём live-событий прогресса от репортера Playwright. Тело —
  // ОДНО событие (обратная совместимость) или МАССИВ событий (батч step-end).
  // Под тем же internalAuth, что и весь /api/v1/qa.
  r.post("/internal/runs/:seq/events", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const events = parseRunEvents(req.body);
    if (!events) {
      res.status(400).json({ error: "невалидное событие" });
      return;
    }
    const result = await applyRunEvents(deps.store, seq, events);
    if (result === "not-found") {
      res.status(404).json({ error: "run not found" });
      return;
    }
    if (result === "conflict") {
      res.status(409).json({ error: "run не в статусе running" });
      return;
    }
    res.json({ ok: true });
  });

  // Внутренний приём кадров живого предпросмотра (CDP screencast, вариант A)
  // от раннера. Кадры эфемерны — НЕ пишутся в Mongo, только в in-memory hub
  // (последний кадр на seq + рассылка активным SSE-подписчикам панели).
  // Под тем же internalAuth, что и весь /api/v1/qa.
  r.post("/internal/runs/:seq/frame", (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const frame = parseLiveFrame(req.body);
    if (!frame) {
      res.status(400).json({ error: "невалидный кадр" });
      return;
    }
    deps.live.publishFrame(seq, frame);
    res.json({ ok: true });
  });

  // Раздача живого предпросмотра панели — Server-Sent Events. EventSource в
  // браузере не умеет слать заголовки, поэтому internalAuth (см.
  // http/internalAuth.ts) пускает этот путь и по ?token=<secret> — тот же
  // приём, что и для статики /artifacts.
  r.get("/runs/:seq/live", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    // Отключаем буферизацию nginx/прочих reverse-proxy — иначе кадры будут
    // копиться в буфере прокси вместо немедленной доставки панели.
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    // Явная сверка со стором: прогон мог уже завершиться (passed/failed/
    // stopped/error) — reconnect EventSource панели к такому seq не должен
    // молча повиснуть на пустой подписке (ни кадра, ни event:end, т.к. раннер
    // уже вызвал hub.end() и больше не вызовет). LiveHub сам по себе тоже не
    // создаёт «зомби»-запись для неактивного seq (см. begin/end в
    // live/hub.ts), но эта проверка — отдельный явный контракт на уровне
    // HTTP, а не расчёт на внутреннее поведение хаба.
    const run = await scopedRun(seq);
    if (!run || run.status !== "running") {
      res.write(
        `event: end\ndata: ${JSON.stringify({
          reason: run ? `прогон уже в статусе ${run.status}` : "run not found",
        })}\n\n`,
      );
      res.end();
      return;
    }

    const result = deps.live.subscribe(seq, res);
    if (result !== "ok") {
      if (result === "limit") {
        // Лимит подписчиков на seq исчерпан — сообщаем и закрываем поток.
        res.write(
          `event: end\ndata: ${JSON.stringify({ error: "слишком много подписчиков" })}\n\n`,
        );
        res.end();
      }
      // "inactive" — гонка между проверкой стора выше и subscribe (сессия
      // успела завершиться); hub уже сам отправил event:end и закрыл поток.
      return;
    }

    // Heartbeat-комментарий раз в ~15с, чтобы прокси/балансировщики не
    // обрывали простаивающее соединение по таймауту.
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch (err) {
        log.warn("live: heartbeat write упал — закрываем подписку", {
          seq,
          err: String(err),
        });
        clearInterval(heartbeat);
        deps.live.unsubscribe(seq, res);
      }
    }, 15_000);

    // На случай, если 'error' на res всплывёт между heartbeat-тиками —
    // не ждём следующего тика, чтобы почистить интервал/подписку.
    res.on("error", () => {
      clearInterval(heartbeat);
      deps.live.unsubscribe(seq, res);
    });

    req.on("close", () => {
      clearInterval(heartbeat);
      deps.live.unsubscribe(seq, res);
    });
  });

  // ── Обратный канал ввода живого экрана (take-control) ───────────────────────
  // Панель шлёт сюда команды ввода (клик/движение/клавиша/скролл) поверх живой
  // трансляции; они копятся в in-memory буфере hub по seq и забираются раннером
  // (e2e-фикстурой) через GET .../internal/runs/:seq/input. Это ПОЛЬЗОВАТЕЛЬСКИЙ
  // поток из панели — как и /live, internalAuth пускает его и по ?token= (fetch
  // из браузера шлёт и заголовок X-Internal-Secret, и токен — работает любой).
  // Тело — одна команда (см. parseLiveInput). Ограничение: интерактив
  // применяется только к Chromium live-прогонам (CDP Input.dispatch*).
  r.post("/runs/:seq/input", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const cmd = parseLiveInput(req.body);
    if (!cmd) {
      res.status(400).json({ error: "невалидная команда ввода" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    // ok=false, если live-сессии для seq нет (не начата/уже завершена) — панель
    // трактует это как «управление недоступно» и молча игнорирует.
    const accepted = deps.live.pushInput(seq, cmd);
    res.json({ ok: accepted });
  });

  // Выдача накопленных команд ввода раннеру (e2e-фикстуре): дренаж буфера.
  // Под тем же internalAuth (X-Internal-Secret), что и /frame и /events.
  r.get("/internal/runs/:seq/input", (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const commands = deps.live.drainInput(seq);
    res.json({ commands });
  });

  r.get("/runs", async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 30), 200);
    // Скоуп по активному проекту (прогоны без projectId — старые данные —
    // видны под ДЕФОЛТНЫМ проектом, см. store/projects.ts).
    const scopeFilter = await activeProjectListFilter(deps.store);
    const runs = await deps.store.runs
      .find(scopeFilter, { projection: { perTest: 0 } })
      .sort({ seq: -1 })
      .limit(limit)
      .toArray();
    res.json({ runs });
  });

  r.get("/runs/:seq", async (req, res) => {
    const run = await scopedRun(Number(req.params.seq));
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    // Аннотация known issues: только на failed-результатах, статус прогона
    // не меняем — это чисто информационная пометка для панели/бота.
    if (run.perTest && run.perTest.length > 0) {
      const issueScope = await activeProjectListFilter(deps.store);
      const active = await deps.store.knownIssues
        .find({ active: true, ...issueScope })
        .toArray();
      if (active.length > 0) {
        const byTestId = new Map<string, KnownIssueDoc>();
        for (const ki of active) {
          const prev = byTestId.get(ki.testId);
          if (!prev || ki.createdAt > prev.createdAt)
            byTestId.set(ki.testId, ki);
        }
        run.perTest = run.perTest.map((t) => {
          if (t.status !== "failed") return t;
          const ki = byTestId.get(testKey(t));
          if (!ki) return t;
          return {
            ...t,
            knownIssue: {
              reason: ki.reason,
              ...(ki.link ? { link: ki.link } : {}),
            },
          };
        });
      }
    }
    res.json({ run });
  });

  // Полный живой лог шагов прогона (журнал run_events): постраничная выборка
  // «после этого id» по возрастанию _id (порядок вставки == хронология).
  // Back-compat: поведение и форма ответа НЕ менялись (см. fetchEventLogPage) —
  // отдаёт ВСЕ типы run_events, включая новые console/network/sse (задача #19).
  // Для фильтрации по каналу — см. GET /runs/:seq/events ниже.
  r.get("/runs/:seq/log", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query.limit ?? 300), 1), 500);
    const after = req.query.after;
    if (typeof after === "string" && after !== "" && !ObjectId.isValid(after)) {
      res.status(400).json({ error: "невалидный after" });
      return;
    }
    const extraFilter: Record<string, unknown> =
      req.query.onlyErrors === "1"
        ? { "payload.error": { $exists: true } }
        : {};
    const page = await fetchEventLogPage(
      deps.store,
      seq,
      limit,
      typeof after === "string" && after !== "" ? after : undefined,
      extraFilter,
    );
    res.json(page);
  });

  // Журнал run_events этого прогона с фильтром по каналу браузерной
  // наблюдаемости (задача #19): `channel=console|network|sse` — события того
  // конкретного типа; `channel=step` — журнал шагов теста (test-begin/
  // test-end/step-end, ровно то же, что и /runs/:seq/log); channel не задан —
  // весь журнал (все типы), как /runs/:seq/log. Пагинация (after/limit) —
  // та же самая (см. fetchEventLogPage) — тот же журнал, только с доп. фильтром.
  r.get("/runs/:seq/events", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query.limit ?? 300), 1), 500);
    const after = req.query.after;
    if (typeof after === "string" && after !== "" && !ObjectId.isValid(after)) {
      res.status(400).json({ error: "невалидный after" });
      return;
    }
    const channel = req.query.channel;
    let typeFilter: Record<string, unknown> = {};
    if (typeof channel === "string" && channel !== "") {
      if (channel === "step") {
        typeFilter = { type: { $in: STEP_CHANNEL_TYPES } };
      } else if (EVENT_CHANNEL_TYPES.includes(channel as RunEventLogType)) {
        typeFilter = { type: channel };
      } else {
        res.status(400).json({ error: "невалидный channel" });
        return;
      }
    }
    const page = await fetchEventLogPage(
      deps.store,
      seq,
      limit,
      typeof after === "string" && after !== "" ? after : undefined,
      typeFilter,
    );
    res.json(page);
  });

  r.post("/runs/:seq/stop", async (req, res) => {
    const seq = Number(req.params.seq);
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const ok = await deps.runner.stop(seq);
    res.json({ stopped: ok });
  });

  // ── Дифф прогонов ────────────────────────────────────────────────────────
  r.get("/runs/:seq/diff", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }

    const against = String(req.query.against ?? "prev");
    const runScope = await runProjectScopeFilter(deps.store, run);
    let baseline: RunDoc | null;
    if (against === "prev") {
      baseline = await findPrevRun(deps.store, run);
    } else if (against === "golden") {
      baseline = await deps.store.runs.findOne({
        suite: run.suite,
        env: run.env,
        golden: true,
        ...runScope,
      });
      if (!baseline) {
        res
          .status(404)
          .json({ error: "golden-прогон для этой suite+env не назначен" });
        return;
      }
    } else if (/^\d+$/.test(against)) {
      baseline = await scopedRun(Number(against));
      if (!baseline) {
        res.status(404).json({ error: `прогон against=${against} не найден` });
        return;
      }
    } else {
      res
        .status(400)
        .json({ error: "against должен быть числом, 'golden' или 'prev'" });
      return;
    }

    const diff = diffRuns(run.perTest ?? [], baseline?.perTest ?? []);
    res.json({
      run: { seq: run.seq, suite: run.suite, env: run.env, status: run.status },
      baseline: baseline
        ? {
            seq: baseline.seq,
            suite: baseline.suite,
            env: baseline.env,
            status: baseline.status,
          }
        : null,
      diff,
    });
  });

  // ── Golden run (эталон) ─────────────────────────────────────────────────
  r.post("/runs/:seq/golden", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const { golden } = req.body as { golden?: boolean };
    if (typeof golden !== "boolean") {
      res.status(400).json({ error: "golden (boolean) обязателен" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const runScope = await runProjectScopeFilter(deps.store, run);
    if (golden) {
      // Сначала снимаем флаг со всех прогонов той же suite+env, затем ставим
      // на целевой: на suite+env должен остаться ровно один golden=true.
      await deps.store.runs.updateMany(
        {
          suite: run.suite,
          env: run.env,
          golden: true,
          ...runScope,
        },
        { $set: { golden: false } },
      );
      await deps.store.runs.updateOne(
        { _id: run._id },
        { $set: { golden: true } },
      );
    } else {
      await deps.store.runs.updateOne(
        { _id: run._id },
        { $set: { golden: false } },
      );
    }
    res.json({ ok: true, seq, golden });
  });

  // ── Bulk-выдача закэшированных LLM-диагнозов прогона ─────────────────────────
  r.get("/runs/:seq/diagnoses", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const diagnoses = await deps.store.aiDiagnoses
      .find({ runSeq: seq })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ seq, diagnoses });
  });

  // ── Тренды (сводка по сценариям) ───────────────────────────────────────────
  r.get("/trends", async (req, res) => {
    // Необязательные фильтры: ?env= и ?suite= (иначе — последние 50 глобально).
    const env = req.query.env ? String(req.query.env) : undefined;
    const suite = req.query.suite ? String(req.query.suite) : undefined;
    const scope = await activeProjectListFilter(deps.store);
    const match: Record<string, unknown> = {
      perTest: { $exists: true },
      ...scope,
    };
    if (env) match.env = env;
    if (suite) match.suite = suite;
    const agg = await deps.store.runs
      .aggregate([
        { $match: match },
        { $sort: { seq: -1 } },
        { $limit: 50 },
        { $unwind: "$perTest" },
        {
          $group: {
            _id: { scenario: "$perTest.scenarioId", title: "$perTest.title" },
            total: { $sum: 1 },
            // Толерантность к историческим записям: до нормализации раннер
            // сохранял сырые статусы JSON-репортера (expected/unexpected).
            passed: {
              $sum: {
                $cond: [
                  { $in: ["$perTest.status", ["passed", "expected"]] },
                  1,
                  0,
                ],
              },
            },
            avgMs: { $avg: "$perTest.durationMs" },
          },
        },
        { $sort: { passed: 1 } },
      ])
      .toArray();
    res.json({ env: env ?? null, suite: suite ?? null, trends: agg });
  });

  // ── Флаки-радар ──────────────────────────────────────────────────────────
  r.get("/flaky", async (req, res) => {
    const windowRaw = Number(req.query.window ?? 20);
    const windowSize = Number.isInteger(windowRaw)
      ? Math.min(Math.max(windowRaw, 2), 200)
      : 20;
    const env = req.query.env ? String(req.query.env) : undefined;
    const filter: Record<string, unknown> = {
      status: { $in: COMPLETED_STATUSES },
      ...(await activeProjectListFilter(deps.store)),
    };
    if (env) filter.env = env;

    const runs = await deps.store.runs
      .find(filter)
      .sort({ seq: -1 })
      .limit(windowSize)
      .toArray();
    // find() отдаёт новые→старые; для корректных flips нужен хронологический
    // порядок (от старого к новому) — см. computeFlaky.
    const chronological = [...runs].reverse();

    const stats = computeFlaky(chronological.map((r) => r.perTest ?? []));
    stats.sort((a, b) => b.score - a.score || b.flips - a.flips);

    const limit = Math.min(Number(req.query.limit ?? 50), 500);
    res.json({
      window: windowSize,
      env: env ?? null,
      runsUsed: runs.length,
      flaky: stats.slice(0, limit),
    });
  });

  // ── Known issues (аннотация известных проблем) ──────────────────────────────
  r.get("/known-issues", async (req, res) => {
    const filter = {
      ...(req.query.active === "true" ? { active: true } : {}),
      ...(await activeProjectListFilter(deps.store)),
    };
    const issues = await deps.store.knownIssues
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ issues });
  });

  r.post("/known-issues", async (req, res) => {
    const { testId, reason, link } = req.body as {
      testId?: string;
      reason?: string;
      link?: string;
    };
    if (!testId || !reason) {
      res.status(400).json({ error: "testId и reason обязательны" });
      return;
    }
    const doc: KnownIssueDoc = {
      testId,
      reason,
      createdAt: new Date(),
      active: true,
      ...(link ? { link } : {}),
      ...(await activeProjectStamp(deps.store)),
    };
    const result = await deps.store.knownIssues.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ issue: doc });
  });

  r.delete("/known-issues/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const result = await deps.store.knownIssues.updateOne(
      {
        _id: new ObjectId(req.params.id),
        ...(await activeProjectListFilter(deps.store)),
      },
      { $set: { active: false } },
    );
    res
      .status(result.matchedCount > 0 ? 200 : 404)
      .json({ ok: result.matchedCount > 0 });
  });

  // ── HITL (human-in-the-loop) ────────────────────────────────────────────────
  r.post("/hitl", async (req, res) => {
    const { kind, prompt, runSeq, timeoutMs } = req.body as {
      kind?: string;
      prompt?: string;
      runSeq?: number;
      timeoutMs?: number;
    };
    if (!kind || !HITL_KINDS.includes(kind as HitlKind)) {
      res
        .status(400)
        .json({ error: `kind должен быть одним из: ${HITL_KINDS.join(", ")}` });
      return;
    }
    if (!prompt) {
      res.status(400).json({ error: "prompt обязателен" });
      return;
    }
    const doc = await deps.hitl.create({
      kind: kind as HitlKind,
      prompt,
      ...(typeof runSeq === "number" ? { runSeq } : {}),
      ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
    });
    res.status(201).json({ id: String(doc._id) });
  });

  r.get("/hitl/pending", async (_req, res) => {
    const prompts = await deps.hitl.listPending();
    res.json({ prompts });
  });

  r.get("/hitl/:id", async (req, res) => {
    // Лонг-полл: держим запрос до финального статуса или до waitMs (poll 500мс).
    const waitMsRaw = Number(req.query.waitMs ?? 0);
    const waitMs = Number.isFinite(waitMsRaw)
      ? Math.min(Math.max(waitMsRaw, 0), 60_000)
      : 0;
    const deadline = Date.now() + waitMs;
    let doc = await deps.hitl.get(req.params.id);
    if (!doc) {
      res.status(404).json({ error: "hitl prompt not found" });
      return;
    }
    while (doc.status === "pending" && Date.now() < deadline) {
      await sleep(500);
      doc = await deps.hitl.get(req.params.id);
      if (!doc) {
        res.status(404).json({ error: "hitl prompt not found" });
        return;
      }
    }
    res.json({ prompt: doc });
  });

  r.post("/hitl/:id/answer", async (req, res) => {
    const { answer, answeredBy } = req.body as {
      answer?: string;
      answeredBy?: string;
    };
    if (typeof answer !== "string") {
      res.status(400).json({ error: "answer обязателен" });
      return;
    }
    const ok = await deps.hitl.answer(req.params.id, answer, answeredBy);
    res.status(ok ? 200 : 409).json({ ok });
  });

  // ── Vault (аккаунты и сессии) ───────────────────────────────────────────────
  r.get("/vault/accounts", async (_req, res) => {
    const accounts = await deps.vault.listAccounts();
    res.json({ accounts });
  });

  r.put("/vault/accounts", async (req, res) => {
    const {
      env,
      role,
      email,
      secret,
      note,
      service,
      plan,
      groupId,
      label,
      authMethod,
      oauthProvider,
      status,
    } = req.body as {
      env?: string;
      role?: string;
      email?: string;
      secret?: string;
      note?: string;
      service?: string;
      plan?: VaultPlan;
      groupId?: string;
      label?: string;
      authMethod?: VaultAuthMethod;
      oauthProvider?: VaultOAuthProvider;
      status?: "active" | "disabled";
    };
    if (!env || !email || !role || !VAULT_ROLES.includes(role as VaultRole)) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    await deps.vault.upsertAccount({
      env,
      role: role as VaultRole,
      email,
      ...(secret !== undefined ? { secret } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(service !== undefined ? { service } : {}),
      ...(plan !== undefined ? { plan } : {}),
      ...(groupId !== undefined ? { groupId } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(authMethod !== undefined ? { authMethod } : {}),
      ...(oauthProvider !== undefined ? { oauthProvider } : {}),
      ...(status !== undefined ? { status } : {}),
    });
    res.json({ ok: true });
  });

  r.delete("/vault/accounts", async (req, res) => {
    const { env, role, email } = req.body as {
      env?: string;
      role?: string;
      email?: string;
    };
    if (!env || !email || !role || !VAULT_ROLES.includes(role as VaultRole)) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    const ok = await deps.vault.deleteAccount(env, role as VaultRole, email);
    res.status(ok ? 200 : 404).json({ ok });
  });

  r.get("/vault/sessions", async (_req, res) => {
    const sessions = await deps.vault.listSessions();
    res.json({ sessions });
  });

  r.post("/vault/sessions", async (req, res) => {
    const {
      env,
      role,
      email,
      storageState,
      name,
      label,
      authMethod,
      service,
      expiresAt,
      domains,
    } = req.body as {
      env?: string;
      role?: string;
      email?: string;
      storageState?: unknown;
      /** Имя именованной сессии в рамках аккаунта; не задано ⇒ "" (основная). */
      name?: string;
      label?: string;
      authMethod?: VaultAuthMethod;
      service?: string;
      /** Предполагаемое протухание сессии (ISO-строка). */
      expiresAt?: string;
      domains?: string[];
    };
    if (!env || !email || !role || !VAULT_ROLES.includes(role as VaultRole)) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    if (storageState === undefined || storageState === null) {
      res.status(400).json({ error: "storageState обязателен" });
      return;
    }
    // storageState принимаем и как объект, и как готовую JSON-строку.
    const stateJson =
      typeof storageState === "string"
        ? storageState
        : JSON.stringify(storageState);
    const id = await deps.vault.saveSession(
      env,
      role as VaultRole,
      email,
      stateJson,
      {
        ...(name !== undefined ? { name } : {}),
        ...(label !== undefined ? { label } : {}),
        ...(authMethod !== undefined ? { authMethod } : {}),
        ...(service !== undefined ? { service } : {}),
        ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt) } : {}),
        ...(domains !== undefined ? { domains } : {}),
      },
    );
    res.status(201).json({ id });
  });

  // ── Пробинг живости именованной сессии (серверный fetch к private-API шлюза) ──
  r.post("/vault/sessions/:id/probe", async (req, res) => {
    const meta = await deps.vault.getSessionStorageById(req.params.id);
    if (!meta) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const target = await gatewayTargetFromActiveProject(deps.store, meta.env);
    if (!target) {
      res
        .status(503)
        .json({ error: `шлюз для окружения '${meta.env}' не сконфигурирован` });
      return;
    }
    // Собираем Cookie из ВСЕХ домен-подходящих кук storageState (а не по одному
    // угаданному имени — см. buildGatewayCookieHeader). Нет подходящих кук —
    // пробировать нечем, сессия нерабочая.
    const cookieHeader = buildGatewayCookieHeader(meta.storageState, target);
    if (cookieHeader === null) {
      await deps.vault.markSessionInvalid(req.params.id);
      res.json({ alive: false });
      return;
    }
    try {
      const result = await probeSessionAlive(
        target,
        cookieHeader,
        deps.fetchImpl,
      );
      if (result.alive) {
        await deps.vault.markSessionProbeOk(req.params.id);
      } else {
        await deps.vault.markSessionInvalid(req.params.id);
      }
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: `probe failed: ${String(err)}` });
    }
  });

  r.delete("/vault/sessions/:id", async (req, res) => {
    const ok = await deps.vault.deleteSession(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // ── Логи (провайдер источника логов — задача #42, см. observability/*) ─────
  r.get("/logs", async (req, res) => {
    const env = String(req.query.env ?? "dev");
    const services = String(req.query.services ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (services.length === 0) {
      res.status(400).json({ error: "services (csv) обязателен" });
      return;
    }
    // Резолв: сначала logSource ЦЕЛИ активного проекта (по env), иначе —
    // фолбэк на process-env (QA_LOKI_*/QA_GRAFANA_*, прежнее поведение) —
    // см. resolveLogSource.ts. Ответ/статусы НЕ меняются относительно
    // прежнего прямого lokiTargetFromEnv+queryLoki.
    let resolved;
    try {
      resolved = await resolveLogSource(
        deps.store,
        env,
        process.env,
        deps.fetchImpl,
        deps.vault,
      );
    } catch (error) {
      res.status(503).json({
        error:
          error instanceof Error
            ? error.message
            : "Не удалось открыть настройки логов цели",
      });
      return;
    }
    if (!resolved) {
      res
        .status(503)
        .json({ error: `Loki для окружения '${env}' не сконфигурирован` });
      return;
    }
    const minutes = Math.min(Number(req.query.minutes ?? 15), 240);
    const to = req.query.to ? new Date(String(req.query.to)) : new Date();
    const from = req.query.from
      ? new Date(String(req.query.from))
      : new Date(to.getTime() - minutes * 60_000);
    const lines = await resolved.provider.fetchLogs({
      services,
      from,
      to,
      contains: req.query.contains ? String(req.query.contains) : undefined,
      limit: Math.min(Number(req.query.limit ?? 100), 500),
    });
    res.json({ lines });
  });

  // ── LLM-ассистент (черновик сценария, диагноз падений) ──────────────────────
  r.get("/ai/step-templates", async (_req, res) => {
    // Белый список шаблонов шагов (для UI-конструктора). Доступен без LLM.
    // Каталог @qa/catalog + доп. шаблоны control-plane (eval_js, задача #40) —
    // см. llm/stepVocabulary.ts allStepTemplates().
    const project =
      (deps.store as unknown as { projects?: unknown }).projects !== undefined
        ? await getActiveProjectDoc(deps.store)
        : undefined;
    res.json({
      templates: allStepTemplates(project?.packRefs),
      packRefs: project?.packRefs ?? [{ id: "generic-web", version: "1" }],
    });
  });

  r.post("/ai/draft", async (req, res) => {
    const draftLlm = llmForFeature(deps.llm, "draft");
    if (!draftLlm) {
      res.status(503).json({ error: "LLM не сконфигурирован" });
      return;
    }
    const draftProject =
      deps.store.projects && deps.store.settings
        ? await getActiveProjectDoc(deps.store)
        : undefined;
    const draftPackRefs = draftProject?.packRefs;
    const { description, currentSteps, instruction, pro } = req.body as {
      description?: string;
      /** Текущие шаги сценария — при наличии вместе с instruction включают режим правки. */
      currentSteps?: unknown;
      /** Инструкция по правке (русский текст) — «добавь проверку X», «убери шаг 3». */
      instruction?: string;
      pro?: boolean;
    };

    // Режим правки: пришли и currentSteps (непустой массив), и instruction —
    // тогда правим существующий сценарий, а не генерируем с нуля.
    const hasEditPayload =
      Array.isArray(currentSteps) &&
      currentSteps.length > 0 &&
      typeof instruction === "string" &&
      instruction.trim() !== "";
    if (hasEditPayload) {
      const parsedSteps = StepsSchema.safeParse(currentSteps);
      if (!parsedSteps.success) {
        res.status(400).json({
          error: "невалидные currentSteps",
          issues: parsedSteps.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        });
        return;
      }
      try {
        const result = await editScenario(
          draftLlm,
          parsedSteps.data,
          instruction.trim(),
          { pro: pro === true, packRefs: draftPackRefs },
        );
        res.json(result);
      } catch (err) {
        if (err instanceof DraftError || err instanceof LlmError) {
          res.status(422).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: `draft failed: ${String(err)}` });
      }
      return;
    }

    // Прежнее поведение: генерация с нуля по description.
    if (typeof description !== "string" || description.trim() === "") {
      res.status(400).json({ error: "description обязателен" });
      return;
    }
    try {
      const result = await draftScenario(draftLlm, description.trim(), {
        pro: pro === true,
        packRefs: draftPackRefs,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DraftError || err instanceof LlmError) {
        res.status(422).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: `draft failed: ${String(err)}` });
    }
  });

  // Ответ /ai/diagnose: старое поле diagnosis (для обратной совместимости) +
  // структурные поля v2, если они есть в документе (старые кэшированные
  // записи без них просто их не отдают — панель на это не полагается пока).
  function diagnosisDocToResponse(doc: AiDiagnosisDoc): {
    diagnosis: string;
    cause?: string;
    failedStep?: string;
    suggestion?: string;
    confidence?: "low" | "medium" | "high";
    likelyKnownIssue?: boolean;
  } {
    return {
      diagnosis: doc.diagnosis,
      ...(doc.cause !== undefined ? { cause: doc.cause } : {}),
      ...(doc.failedStep !== undefined ? { failedStep: doc.failedStep } : {}),
      ...(doc.suggestion !== undefined ? { suggestion: doc.suggestion } : {}),
      ...(doc.confidence !== undefined ? { confidence: doc.confidence } : {}),
      ...(doc.likelyKnownIssue !== undefined
        ? { likelyKnownIssue: doc.likelyKnownIssue }
        : {}),
    };
  }

  // Ручной/принудительный ре-диагноз. Обычно панель читает уже готовое из
  // кэша (наполненного авто-триггером на failed-прогонах, см. llm/autoDiagnose.ts) —
  // эта ручка нужна для незакэшированных случаев и для ?force (пересчёт).
  r.post("/ai/diagnose", async (req, res) => {
    const diagnoseLlm = llmForFeature(deps.llm, "diagnose");
    if (!diagnoseLlm) {
      res.status(503).json({ error: "LLM не сконфигурирован" });
      return;
    }
    const { runSeq, testId, pro } = req.body as {
      runSeq?: number;
      testId?: string;
      pro?: boolean;
    };
    if (typeof runSeq !== "number" || typeof testId !== "string" || !testId) {
      res
        .status(400)
        .json({ error: "runSeq (number) и testId (string) обязательны" });
      return;
    }
    const force = req.query.force === "1" || req.query.force === "true";
    // Кэш по (runSeq, testId): повторный запрос — без обращения к LLM, кроме
    // ?force (принудительный пересчёт — перезаписывает кэш).
    const run = await scopedRun(runSeq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const cached = await deps.store.aiDiagnoses.findOne({ runSeq, testId });
    if (cached && !force) {
      res.json({ ...diagnosisDocToResponse(cached), cached: true });
      return;
    }
    const target = (run.perTest ?? []).find((t) => testKey(t) === testId);
    if (!target) {
      res.status(404).json({ error: "тест не найден в прогоне" });
      return;
    }
    try {
      const ctx = await buildDiagnoseContext(deps.store, run, target);
      const result = await diagnoseTest(diagnoseLlm, ctx, {
        pro: pro === true,
      });
      const doc: AiDiagnosisDoc = {
        runSeq,
        testId,
        diagnosis: result.summary,
        model: diagnoseLlm.modelName(pro === true),
        createdAt: new Date(),
        cause: result.cause,
        failedStep: result.failedStep,
        suggestion: result.suggestion,
        confidence: result.confidence,
        likelyKnownIssue: result.likelyKnownIssue,
      };
      let responseDoc: AiDiagnosisDoc = doc;
      let cached = false;
      if (force) {
        await deps.store.aiDiagnoses.updateOne(
          { runSeq, testId },
          { $set: doc },
          { upsert: true },
        );
      } else {
        try {
          await deps.store.aiDiagnoses.insertOne(doc);
        } catch (insertErr) {
          // Гонка с параллельным диагнозом ТОГО ЖЕ (runSeq,testId) — авто-триггер
          // (см. llm/autoDiagnose.ts, срабатывает на failed-прогонах) или другой
          // ручной запрос успели вставить запись первыми: уникальный индекс
          // (runSeq,testId) даёт E11000. Раньше это падало 500 пользователю
          // (см. код-ревью FIX8) — теперь читаем уже вставленный документ
          // конкурента и отдаём его как кэш, вместо повторной ошибки. Настоящие
          // ошибки драйвера (НЕ duplicate key) по-прежнему не глотаем.
          if (!isDuplicateKeyError(insertErr)) throw insertErr;
          const winner = await deps.store.aiDiagnoses.findOne({
            runSeq,
            testId,
          });
          if (!winner) throw insertErr; // крайне маловероятно — пробрасываем
          responseDoc = winner as AiDiagnosisDoc;
          cached = true;
        }
      }
      res.json({ ...diagnosisDocToResponse(responseDoc), cached });
    } catch (err) {
      if (err instanceof LlmError) {
        res.status(422).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: `diagnose failed: ${String(err)}` });
    }
  });

  // ── Точки расширения (accounts/account-groups/schedules/webhooks/catalog-groups/visual/scenario-templates/live-input) монтирует бэкенд-агент здесь ──
  r.use(
    schedulesRouter({
      store: deps.store,
      ...(deps.scheduleManager
        ? { scheduleManager: deps.scheduleManager }
        : {}),
    }),
  );
  r.use(webhooksRouter({ store: deps.store }));
  r.use(accountsRouter({ vault: deps.vault, store: deps.store }));
  r.use(accountGroupsRouter({ store: deps.store }));
  r.use(
    catalogGroupsRouter({ store: deps.store, catalogPath: deps.catalogPath }),
  );
  r.use(
    scenarioGroupsRouter({
      store: deps.store,
      runner: deps.runner,
      catalogPath: deps.catalogPath,
    }),
  );
  r.use(browserProfilesRouter({ store: deps.store }));
  if (deps.testAssetsDir) {
    r.use(
      testAssetsRouter({
        store: deps.store,
        root: deps.testAssetsDir,
        maxBytes: deps.testAssetMaxBytes,
        projectMaxBytes: deps.testAssetProjectMaxBytes,
        ...(deps.testAssetGenerator
          ? { generator: deps.testAssetGenerator }
          : {}),
      }),
    );
  }
  r.use(visualRouter({ store: deps.store }));
  r.use(scenarioTemplatesRouter({ store: deps.store }));
  r.use(projectsRouter({ store: deps.store, vault: deps.vault }));
  r.use(
    aiAgentRouter({
      store: deps.store,
      catalogPath: deps.catalogPath,
      runner: deps.runner,
      vault: deps.vault,
      webFetch: deps.webFetch ?? UNCONFIGURED_WEB_FETCH,
      ...(deps.llm ? { llm: llmForFeature(deps.llm, "agent")! } : {}),
      ...(deps.agentDryRunTimeoutMs
        ? { dryRunTimeoutMs: deps.agentDryRunTimeoutMs }
        : {}),
      ...(deps.testAssetsDir ? { testAssetsDir: deps.testAssetsDir } : {}),
      ...(deps.testAssetGenerator
        ? { testAssetGenerator: deps.testAssetGenerator }
        : {}),
    }),
  );

  return r;
}

/**
 * Генерирует уникальный id вида `custom.<slug>` из заголовка.
 *
 * Слаг — латиница/цифры из заголовка (кириллица отбрасывается); если пусто —
 * случайный хвост. При коллизии добавляется числовой суффикс.
 *
 * @param store Store (для проверки уникальности id).
 * @param title Заголовок сценария.
 * @returns Уникальный id.
 */
export async function uniqueCustomId(
  store: Store,
  title: string,
): Promise<string> {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || `s-${Math.random().toString(16).slice(2, 10)}`;
  let candidate = `custom.${base}`;
  let n = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await store.customScenarios.findOne({ id: candidate })) {
    candidate = `custom.${base}-${n++}`;
  }
  return candidate;
}

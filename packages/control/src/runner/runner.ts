import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { Store } from "../store/mongo.js";
import type {
  RunDoc,
  RunTestAttachment,
  RunTestResult,
  RunTrigger,
} from "../store/types.js";
import type { LiveHub } from "../live/hub.js";
import { log } from "../log.js";

/**
 * Раннер прогонов: очередь в Mongo (конкурентность 1), спавн
 * `npx playwright test` child-process'ом, сбор JSON-результатов, ретенция.
 *
 * Suite → аргументы Playwright: known-суиты мапятся на grep по тегам/каталогам;
 * произвольное значение трактуется как путь/grep-паттерн.
 */
export class Runner {
  private current: ChildProcess | null = null;
  private currentRunId: string | null = null;
  private stopping = false;
  private loopTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly opts: {
      e2eDir: string;
      artifactsDir: string;
      retentionRuns: number;
      /** Путь к catalog.json (для резолва именованных суит). */
      catalogPath?: string;
      /** Порт control-plane (прокидывается тестам как QA_CONTROL_URL). */
      controlPort?: number;
      /** Внутренний секрет (прокидывается тестам как QA_INTERNAL_SECRET). */
      internalSecret?: string;
      /** Реестр живых кадров (CDP screencast) — для завершения live-сессий. */
      hub?: LiveHub;
    },
  ) {}

  /**
   * Выбирает storageState для прогона кастомных сценариев конструктора.
   *
   * Кастомные сценарии должны исполняться ПОД захваченной авторизованной
   * сессией (`.auth/user.json`), чтобы бот отвечал под логином, а не упирался в
   * дневной лимит гостя. Признак настоящей сессии — непустой `origins` (куки +
   * localStorage от `auth:capture`, см. e2e/src/global-setup.ts). Если файла
   * нет / он без `origins` — фолбэк на гостевой `.auth/guest.json` (прогон не
   * падает, идёт как раньше — гостем).
   *
   * @returns Путь к storageState и флаг `authed` (для лога/отчёта).
   */
  private async resolveCustomStorageState(): Promise<{
    path: string;
    authed: boolean;
  }> {
    const authDirPath = resolve(this.opts.e2eDir, ".auth");
    const userPath = join(authDirPath, "user.json");
    const guestPath = join(authDirPath, "guest.json");
    try {
      const parsed = JSON.parse(await readFile(userPath, "utf8")) as {
        origins?: unknown[];
      };
      if (Array.isArray(parsed.origins) && parsed.origins.length > 0) {
        return { path: userPath, authed: true };
      }
    } catch {
      // нет файла/невалиден — гостевой фолбэк ниже
    }
    return { path: guestPath, authed: false };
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
  }): Promise<RunDoc> {
    const scenarios = input.scenarios?.filter((s) => s.trim() !== "");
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
    };
    const res = await this.store.runs.insertOne(doc);
    doc._id = res.insertedId;
    log.info("run enqueued", {
      seq: doc.seq,
      suite: doc.suite,
      env: doc.env,
      scenarios: doc.scenarios?.length ?? 0,
      live: doc.live === true,
    });
    return doc;
  }

  /** Запускает фоновый цикл обработки очереди. */
  start(pollMs = 3000): void {
    const tick = async (): Promise<void> => {
      if (!this.current) {
        await this.claimAndRun().catch((err) =>
          log.error("runner tick failed", { err: String(err) }),
        );
      }
      this.loopTimer = setTimeout(tick, pollMs);
    };
    this.loopTimer = setTimeout(tick, pollMs);
  }

  async shutdown(): Promise<void> {
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.current) this.current.kill("SIGTERM");
  }

  /** Останавливает текущий прогон (по seq). Возвращает true, если остановлен. */
  async stop(seq: number): Promise<boolean> {
    const run = await this.store.runs.findOne({ seq });
    if (!run || !this.currentRunId || String(run._id) !== this.currentRunId)
      return false;
    this.stopping = true;
    this.current?.kill("SIGTERM");
    return true;
  }

  /** Забирает один прогон из очереди и исполняет его. */
  private async claimAndRun(): Promise<void> {
    const claimed = await this.store.runs.findOneAndUpdate(
      { status: "queued" },
      {
        $set: {
          status: "running",
          startedAt: new Date(),
          // Обнуляем live-прогресс и инкрементальный perTest на старте прогона:
          // события репортера наполнят их заново, финальный парс JSON заменит.
          progress: { current: null, done: 0, total: 0 },
          perTest: [],
        },
      },
      { sort: { createdAt: 1 }, returnDocument: "after" },
    );
    if (!claimed) return;

    const runId = String(claimed._id);
    this.currentRunId = runId;
    this.stopping = false;

    const artifacts = resolve(this.opts.artifactsDir, `run-${claimed.seq}`);
    await mkdir(artifacts, { recursive: true });

    // Стадии: авторизованные спеки делят один аккаунт и НЕ параллелятся между
    // собой (workers=1), гостевые проекты — параллельно, но щадяще для стенда
    // (workers=4). --retries=1 впитывает сетевые флаки живого стенда.
    //
    // Приоритет — явный список сценариев (scenarios): резолвим его в файлы;
    // иначе — обычная суита.
    const catalog = await this.readCatalog();
    let stages: RunStage[];
    let unknownIds: string[] = [];
    if (claimed.scenarios && claimed.scenarios.length > 0) {
      const resolved = scenarioStages(claimed.scenarios, catalog);
      stages = resolved.stages;
      unknownIds = resolved.unknownIds;
      // Кастомные сценарии: выгружаем из Mongo во временный файл и добавляем
      // стадию с generic-спекой (workers=1 — щадяще для chat-шагов гостя).
      if (resolved.customIds.length > 0) {
        const found = await this.store.customScenarios
          .find({ id: { $in: resolved.customIds }, archived: false })
          .toArray();
        const foundIds = new Set(found.map((c) => c.id));
        for (const id of resolved.customIds) {
          if (!foundIds.has(id)) unknownIds.push(id);
        }
        if (found.length > 0) {
          const file = join(artifacts, "custom-scenarios.json");
          await writeFile(
            file,
            JSON.stringify(
              found.map((c) => ({ id: c.id, title: c.title, steps: c.steps })),
              null,
              2,
            ),
            "utf8",
          );
          // Кастомные сценарии конструктора гоняем под захваченной
          // авторизованной сессией (проект custom-auth), иначе бот упирается в
          // дневной лимит гостя и не отвечает. Если сессии нет — фолбэк на
          // гостя (см. resolveCustomStorageState / buildCustomStage).
          const storage = await this.resolveCustomStorageState();
          stages.push(buildCustomStage(file, storage.path));
          log.info("custom scenarios resolved", {
            seq: claimed.seq,
            count: found.length,
            authed: storage.authed,
          });
        }
      }
      if (unknownIds.length > 0) {
        log.warn("run has unresolved scenarios", {
          seq: claimed.seq,
          unknownIds,
        });
      }
      // Ни одного валидного файла — завершаем прогон ошибкой, не спавним ничего.
      if (stages.length === 0) {
        const msg = `не удалось резолвить ни одного сценария (неизвестные/ручные: ${unknownIds.join(", ")})`;
        this.currentRunId = null;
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
          seq: claimed.seq,
          unknownIds,
        });
        this.opts.hub?.end(claimed.seq);
        return;
      }
    } else {
      stages = suiteStages(claimed.suite, catalog);
    }

    // Live-прогон (CDP screencast, вариант A): одна наблюдаемая сессия —
    // без дробления на параллельные guest/auth стадии, workers=1.
    if (claimed.live === true) {
      stages = [collapseToLiveStage(stages)];
      // Явное начало live-сессии в реестре кадров (см. begin() в
      // live/hub.ts) — ДО этого publishFrame/subscribe для seq игнорируются
      // хабом, чтобы не плодить «зомби»-записи на не-live/незапущенные seq.
      this.opts.hub?.begin(claimed.seq);
    }

    let tail = "";
    let anyExitNonZero = false;
    const allPerTest: RunTestResult[] = [];

    for (let i = 0; i < stages.length && !this.stopping; i++) {
      const stage = stages[i]!;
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
        "--reporter=json,html,./src/reporters/controlReporter.ts",
      ];
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...(stage.env ?? {}),
        QA_ENV: claimed.env,
        QA_PLATFORMS: claimed.platforms || "",
        QA_RUN_SEQ: String(claimed.seq),
        // Адрес control-plane и секрет для controlReporter (см. reporters/).
        QA_CONTROL_URL: this.opts.controlPort
          ? `http://127.0.0.1:${this.opts.controlPort}`
          : "",
        QA_INTERNAL_SECRET: this.opts.internalSecret ?? "",
        PLAYWRIGHT_JSON_OUTPUT_NAME: jsonOut,
        PLAYWRIGHT_HTML_REPORT: htmlDir,
        PLAYWRIGHT_HTML_OPEN: "never",
        PW_TEST_REPORTER: "",
        // Признак live-режима для теста/фикстур (см. QA-контракт): включает
        // отправку кадров CDP screencast в control-plane.
        ...(claimed.live === true ? { QA_LIVE: "1" } : {}),
      };

      log.info("run stage started", {
        seq: claimed.seq,
        stage: `${i + 1}/${stages.length}`,
        args: args.join(" "),
      });
      const child = spawn("npx", args, {
        cwd: resolve(this.opts.e2eDir),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.current = child;
      const keepTail = (chunk: Buffer): void => {
        tail = (tail + chunk.toString()).slice(-8000);
      };
      child.stdout?.on("data", keepTail);
      child.stderr?.on("data", keepTail);

      const exitCode: number = await new Promise((resolveExit) => {
        child.on("close", (code) => resolveExit(code ?? -1));
      });
      this.current = null;
      if (exitCode !== 0) anyExitNonZero = true;

      const parsed = await parseResults(
        jsonOut,
        resolve(this.opts.artifactsDir),
      );
      allPerTest.push(...parsed.perTest);
    }
    this.currentRunId = null;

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
    const status: RunDoc["status"] = this.stopping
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
      seq: claimed.seq,
      status,
      anyExitNonZero,
      unknownIds: unknownIds.length,
    });

    // Прогон покинул running (успех/провал/стоп) — закрываем live-SSE
    // (если он был), панель переключается на видео-артефакт.
    this.opts.hub?.end(claimed.seq);

    await this.applyRetention().catch((err) =>
      log.warn("retention failed", { err: String(err) }),
    );
  }

  /** Удаляет артефакты прогонов сверх лимита ретенции (записи в Mongo остаются). */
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
  return { args, workers: 1, ...(Object.keys(env).length > 0 ? { env } : {}) };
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
 * `QA_CUSTOM_STORAGE_STATE` (см. e2e/playwright.config.ts): авторизованная
 * сессия, если захвачена, иначе гость. `workers=1` — щадяще для chat-шагов и
 * потому что авторизованный прогон делит один тестовый аккаунт.
 *
 * Флаг `--project=custom-auth` избыточен для резолва (спека матчится только
 * этим проектом — гостевые web-проекты исключают каталог custom, см.
 * WEB_TEST_IGNORE в конфиге), но оставлен явным для не-live прогонов. В
 * live-режиме его срезает {@link collapseToLiveStage} — это безопасно: спека
 * всё равно резолвится ровно в custom-auth по testDir.
 *
 * @param scenariosFile    Путь к выгруженному JSON кастомных сценариев.
 * @param storageStatePath Путь к storageState (…/user.json | …/guest.json).
 * @returns Стадия прогона.
 */
export function buildCustomStage(
  scenariosFile: string,
  storageStatePath: string,
): RunStage {
  return {
    args: [CUSTOM_SCENARIOS_SPEC, `--project=${CUSTOM_AUTH_PROJECT}`],
    workers: 1,
    env: {
      QA_CUSTOM_SCENARIOS_FILE: scenariosFile,
      QA_CUSTOM_STORAGE_STATE: storageStatePath,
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

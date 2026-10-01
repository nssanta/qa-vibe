import cron from "node-cron";
import { controlListenHost, loadConfig } from "./config.js";
import { Store } from "./store/mongo.js";
import { ensureDefaultProject } from "./store/projects.js";
import { ensureBuiltinBrowserProfiles } from "./store/browserProfiles.js";
import { Runner } from "./runner/runner.js";
import { HitlBroker } from "./hitl/broker.js";
import { Vault } from "./vault/vault.js";
import { migrateLegacyTargetLogSecrets } from "./vault/migrateTargetSecrets.js";
import { HttpLlmClient } from "./llm/client.js";
import { LlmSettingsStore } from "./llm/settings.js";
import { RoutedLlmClient } from "./llm/routedClient.js";
import { runAutoDiagnose } from "./llm/autoDiagnose.js";
import { HttpWebFetchClient } from "./llm/webFetch.js";
import { LiveHub } from "./live/hub.js";
import { ScheduleManager } from "./schedules/manager.js";
import { WebhookSender } from "./webhooks/sender.js";
import { createApp } from "./app.js";
import { listenHttp } from "./http/listen.js";
import { log } from "./log.js";
import type { RunDoc } from "./store/types.js";
import { resolve } from "node:path";

/**
 * Точка входа control-plane: Mongo → Runner → HTTP → cron; graceful shutdown.
 */
async function main(): Promise<void> {
  // Страховка от одиночной ошибки сокета (см. код-ревью MAJOR 3): try/catch +
  // Последний рубеж — ТОЛЬКО логирование необработанных промис-реджектов
  // (безопасно, процесс не валим). uncaughtException НАМЕРЕННО не перехватываем:
  // Node рекомендует падать после него (состояние процесса непредсказуемо), а
  // глушить — опасно. Реальный сценарий-мотиватор (ошибка записи в разорванный
  // SSE-сокет) закрыт адресно на res-уровне: res.on('error') + try/catch в
  // live/hub.ts и http/api.ts — глобальный костыль поверх не нужен.
  process.on("unhandledRejection", (reason) => {
    log.error("unhandled rejection — залогировано, процесс не валим", {
      reason: String(reason),
    });
  });

  const config = loadConfig();
  const store = new Store(config.mongoUri, config.dbName);
  await store.connect();
  // Сид дефолтного проекта ЗДЕСЬ, последовательно, ДО приёма запросов (см.
  // код-ревью FIX1, HIGH): раньше сид был ленивым — на первом обращении
  // какого-либо запроса (probe/каталог/т.п.), и параллельные первые запросы
  // панели могли гонку check-then-act в ensureDefaultProject и создать 2+
  // проекта с isDefault:true. Явный await здесь закрывает окно гонки —
  // к моменту listen() дефолтный проект уже гарантированно ровно один
  // (доп. страховка на уровне БД — partial-unique индекс, см. mongo.ts).
  const defaultProject = await ensureDefaultProject(store);
  // Vault создаётся до Runner: адаптеры runtime получают доступ к
  // краткоживущей расшифровке target secrets, не через process.env/Mongo.
  const vault = new Vault(store, config.vaultKey);
  const migratedLogSecrets = await migrateLegacyTargetLogSecrets(store, vault);
  if (migratedLogSecrets > 0) {
    log.info("migrated legacy target log secrets", {
      projects: migratedLogSecrets,
    });
  }
  const llmSettings = new LlmSettingsStore(
    store,
    config.vaultKey,
    config.llmCustomHostAllowlist,
  );
  // Сид builtin-профилей браузера (задача #31) — идемпотентно, стамповано
  // ДЕФОЛТНЫМ проектом (см. store/browserProfiles.ts). Тот же порядок, что и
  // выше: ДО приёма запросов, чтобы панель сразу видела стартовый набор.
  await ensureBuiltinBrowserProfiles(store, String(defaultProject._id));

  const catalogPath = resolve(config.e2eDir, "..", "catalog", "catalog.json");
  // Реестр живых кадров (CDP screencast, вариант A): раннер публикует кадры
  // и завершает live-сессию, HTTP-роуты (api.ts) отдают SSE панели.
  const liveHub = new LiveHub();
  // Доставка вебхуков по завершении прогона (подписки + per-schedule webhookUrl).
  const webhookSender = new WebhookSender(store);

  // LLM-клиент для ai/* ручек — только если сконфигурирован (иначе фичи 503).
  // Объявлен ДО onRunFinished/Runner: колбэк ссылается на `llm` замыканием.
  const llm = new RoutedLlmClient(llmSettings, config.llm);
  if (HttpLlmClient.isConfigured(config.llm)) {
    log.info("llm configured", { model: config.llm.model });
  } else {
    log.info("legacy llm not configured — ждём маршрут из Настроек LLM");
  }

  // Колбэк раннера на завершение прогона (контракт `opts.onRunFinished`):
  // раннер вызывает его ровно раз при финализации прогона — доставляем
  // вебхуки и (если включено и failed) авто-диагностируем упавшие тесты.
  const onRunFinished = (run: RunDoc): void => {
    void webhookSender.deliverForRun(run).catch((err) =>
      log.warn("webhook delivery failed", {
        seq: run.seq,
        err: String(err),
      }),
    );
    if (config.autoDiagnose) {
      void runAutoDiagnose(
        { store, llm: llm.forFeature("diagnose") },
        run,
      ).catch((err) =>
        log.warn("auto-diagnose failed", {
          seq: run.seq,
          err: String(err),
        }),
      );
    }
  };
  const runner = new Runner(store, {
    e2eDir: config.e2eDir,
    artifactsDir: config.artifactsDir,
    testAssetsDir: config.testAssetsDir,
    retentionRuns: config.retentionRuns,
    catalogPath,
    testPackRoot: resolve(config.e2eDir, "../.."),
    controlPort: config.port,
    internalSecret: config.internalSecret,
    hub: liveHub,
    vault,
    // Параллельность из config (фолбэк на env оставлен внутри Runner).
    maxConcurrentRuns: config.maxConcurrentRuns,
    onRunFinished,
  });
  // Сброс «зомби» running-прогонов прошлого процесса (после SIGKILL/краша) —
  // ДО start(), пока пул пуст (все running гарантированно осиротевшие).

  // Менеджер расписаний: поднимает включённые расписания из БД и держит
  // cron-задачи в синхроне с БД при CRUD /schedules.
  const scheduleManager = new ScheduleManager({ store, runner });

  const hitl = new HitlBroker(store, config.hitlTimeoutMs);

  // «Зрение» ИИ-агента сборки сценариев (web-search-engine) — конфигурируется
  // независимо от llm: web_fetch может быть выключен даже при рабочем LLM
  // (агент тогда опирается на inspect/dry_run, см. llm/agentLoop.ts).
  const webFetch = new HttpWebFetchClient(config.webFetch);
  if (webFetch.isConfigured()) {
    log.info("ai agent web_fetch configured", {
      baseUrl: config.webFetch.baseUrl,
    });
  } else {
    log.info(
      "ai agent web_fetch not configured — tool web_fetch будет недоступен",
    );
  }

  const app = createApp({
    config,
    store,
    runner,
    catalogPath,
    hitl,
    vault,
    live: liveHub,
    scheduleManager,
    webFetch,
    agentDryRunTimeoutMs: config.agentDryRunTimeoutMs,
    llm,
    llmSettings,
  });
  const host = controlListenHost(config);
  const server = await listenHttp(app, config.port, host).catch(
    async (error) => {
      await store.close();
      throw error;
    },
  );
  // No queue claims, cron callbacks, stale-run resets, or HITL timers until
  // this process owns the socket. A bind failure exits through main().catch.
  await runner.reclaimStale();
  const registeredSchedules = await scheduleManager.loadAll();
  hitl.start();
  runner.start();
  log.info("qa-control listening", { host, port: config.port });

  // Легаси-совместимость: единый ежедневный прогон из QA_DAILY_CRON оставляем
  // ТОЛЬКО если в БД ещё нет расписаний (иначе источник истины — менеджер).
  if (config.dailyCron !== "" && registeredSchedules === 0) {
    cron.schedule(config.dailyCron, () => {
      void runner.enqueue({
        suite: "daily",
        env: config.dailyEnv,
        trigger: { type: "cron" },
      });
    });
    log.info("daily cron scheduled (legacy fallback)", {
      cron: config.dailyCron,
      env: config.dailyEnv,
    });
  }

  const shutdown = (): void => {
    log.info("shutting down");
    server.close();
    scheduleManager.stopAll();
    void Promise.all([runner.shutdown(), hitl.shutdown()]).then(() =>
      store.close(),
    );
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  log.error("fatal", { err: String(err) });
  process.exit(1);
});

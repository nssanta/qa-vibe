import express, { type Express } from "express";
import { resolve } from "node:path";
import type { Config } from "./config.js";
import type { Store } from "./store/mongo.js";
import type { Runner } from "./runner/runner.js";
import type { HitlBroker } from "./hitl/broker.js";
import type { Vault } from "./vault/vault.js";
import type { LlmClient } from "./llm/client.js";
import type { WebFetchClient } from "./llm/webFetch.js";
import type { LiveHub } from "./live/hub.js";
import type { ScheduleManager } from "./schedules/manager.js";
import type { LlmSettingsStore } from "./llm/settings.js";
import { apiRouter } from "./http/api.js";
import { internalAuth } from "./http/internalAuth.js";
import { FixtureSandboxClient } from "./testAssets/fixtureSandbox.js";
import { SandboxTestAssetGenerator } from "./testAssets/generator.js";

/**
 * Сборка Express-приложения отдельно от старта сервера (тестируемость —
 * конвенция tools-service).
 */
export function createApp(deps: {
  config: Config;
  store: Store;
  runner: Runner;
  catalogPath: string;
  hitl: HitlBroker;
  vault: Vault;
  /** Реестр живых кадров прогонов (CDP screencast, вариант A). */
  live: LiveHub;
  /** LLM-клиент для ai/* ручек (undefined = LLM-фичи выключены). */
  llm?: LlmClient;
  llmSettings?: LlmSettingsStore;
  /** «Зрение» ИИ-агента сборки сценариев; undefined = тул web_fetch недоступен. */
  webFetch?: WebFetchClient;
  /** Таймаут поллинга dry_run-прогона ИИ-агента, мс. */
  agentDryRunTimeoutMs?: number;
  /** Менеджер cron-расписаний (для перерегистрации при CRUD /schedules). */
  scheduleManager?: ScheduleManager;
}): Express {
  const app = express();
  app.disable("x-powered-by");

  // Health — до auth (нужен контейнерному healthcheck).
  app.get(["/health", "/healthz"], (_req, res) => {
    res.json({ ok: true, service: "qa-control" });
  });

  // Артефакты прогонов (HTML-отчёты Playwright) — статикой.
  app.use(
    "/artifacts",
    internalAuth(deps.config.internalSecret),
    express.static(resolve(deps.config.artifactsDir)),
  );

  // Локальная панель защищена loopback-публикацией и не получает секрет в JS.
  // В proxy-режиме gateway server-side добавляет X-Internal-Secret.
  const apiSecret =
    deps.config.panelAccessMode === "proxy" ? deps.config.internalSecret : "";
  app.use(
    "/api/v1/qa",
    internalAuth(apiSecret),
    apiRouter({
      store: deps.store,
      runner: deps.runner,
      catalogPath: deps.catalogPath,
      testAssetsDir: deps.config.testAssetsDir,
      testAssetMaxBytes: deps.config.testAssetMaxBytes,
      testAssetProjectMaxBytes: deps.config.testAssetProjectMaxBytes,
      ...(deps.config.fixtureSandboxUrl !== ""
        ? {
            testAssetGenerator: new SandboxTestAssetGenerator(
              deps.store,
              deps.config.testAssetsDir,
              new FixtureSandboxClient(deps.config.fixtureSandboxUrl),
            ),
          }
        : {}),
      testPackRoot: resolve(deps.config.e2eDir, "../.."),
      hitl: deps.hitl,
      vault: deps.vault,
      live: deps.live,
      ...(deps.llm ? { llm: deps.llm } : {}),
      ...(deps.llmSettings ? { llmSettings: deps.llmSettings } : {}),
      ...(deps.webFetch ? { webFetch: deps.webFetch } : {}),
      ...(deps.agentDryRunTimeoutMs
        ? { agentDryRunTimeoutMs: deps.agentDryRunTimeoutMs }
        : {}),
      ...(deps.scheduleManager
        ? { scheduleManager: deps.scheduleManager }
        : {}),
    }),
  );

  // Веб-панель (SPA @qa/panel, собранная в dist) — статикой с SPA-фолбэком.
  // Same-origin: панель ходит в /api/v1/qa без CORS. Каталог задаётся конфигом;
  // если сборки нет (пусто) — маршрут просто не монтируется.
  if (deps.config.panelDir !== "") {
    const panelDir = resolve(deps.config.panelDir);
    // index.html — всегда no-cache (иначе после пересборки браузер держит
    // старые ссылки на хэшированные ассеты); сами ассеты хэшированы Vite,
    // их можно кэшировать надолго.
    app.use(
      express.static(panelDir, {
        setHeaders: (res, path) => {
          if (path.endsWith("index.html")) {
            res.setHeader("Cache-Control", "no-cache");
          } else {
            res.setHeader("Cache-Control", "public, max-age=86400, immutable");
          }
        },
      }),
    );
    app.get(/^\/(?!api\/|artifacts\/|health).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(resolve(panelDir, "index.html"));
    });
  }

  return app;
}

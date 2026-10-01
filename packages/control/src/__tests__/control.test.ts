import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../config.js";
import { suiteArgs } from "../runner/runner.js";

test("loadConfig: дефолты и валидация порта", () => {
  const cfg = loadConfig({});
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.dbName, "qa_db");
  assert.equal(cfg.retentionRuns, 30);
  assert.throws(() => loadConfig({ PORT: "нет" }));
  assert.throws(() => loadConfig({ PORT: "70000" }));
});

test("loadConfig: env-переопределения", () => {
  const cfg = loadConfig({
    PORT: "9090",
    QA_DB_NAME: "qa_test",
    QA_DAILY_CRON: "0 6 * * *",
  });
  assert.equal(cfg.port, 9090);
  assert.equal(cfg.dbName, "qa_test");
  assert.equal(cfg.dailyCron, "0 6 * * *");
});

test("loadConfig: local/proxy доступ панели fail-fast и custom allowlist", () => {
  assert.throws(
    () => loadConfig({ INTERNAL_SECRET: "не-должен-попасть-в-браузер" }),
    /local требует пустой INTERNAL_SECRET/,
  );
  assert.throws(
    () => loadConfig({ QA_PANEL_ACCESS_MODE: "proxy" }),
    /proxy требует непустой INTERNAL_SECRET/,
  );
  const cfg = loadConfig({
    QA_PANEL_ACCESS_MODE: "proxy",
    INTERNAL_SECRET: "server-only",
    QA_LLM_CUSTOM_HOST_ALLOWLIST: " LLM.EXAMPLE.COM,api.example.org ",
  });
  assert.equal(cfg.panelAccessMode, "proxy");
  assert.deepEqual(cfg.llmCustomHostAllowlist, [
    "llm.example.com",
    "api.example.org",
  ]);
});

test("suiteArgs: маппинг суит на аргументы Playwright", () => {
  assert.deepEqual(suiteArgs("all"), []);
  assert.deepEqual(suiteArgs("atlas"), ["--project", "atlas"]);
  assert.deepEqual(suiteArgs("tests/web/settings"), ["tests/web/settings"]);
  assert.deepEqual(suiteArgs("web.chat-send"), ["--grep", "web.chat-send"]);
});

test("suiteArgs: именованная суита резолвится файлами из каталога", () => {
  const catalog = {
    suites: { daily: ["a", "b", "m"] },
    scenarios: [
      {
        id: "a",
        suites: ["daily"],
        kind: "auto",
        sourceFile: "tests/web/a.spec.ts",
      },
      {
        id: "b",
        suites: ["daily", "smoke"],
        kind: "auto",
        sourceFile: "tests/web/b.spec.ts",
      },
      { id: "m", suites: ["daily"], kind: "manual" }, // ручной — не попадает в файлы
      {
        id: "c",
        suites: ["regression"],
        kind: "auto",
        sourceFile: "tests/web/c.spec.ts",
      },
    ],
  };
  assert.deepEqual(suiteArgs("daily", catalog), [
    "tests/web/a.spec.ts",
    "tests/web/b.spec.ts",
  ]);
  // Неизвестная суита при наличии каталога — фолбэк на grep.
  assert.deepEqual(suiteArgs("nightly", catalog), ["--grep", "nightly"]);
  // Без каталога — grep-фолбэк.
  assert.deepEqual(suiteArgs("daily", null), ["--grep", "daily"]);
});

test("suiteStages: all selects only the built-in Atlas runtime", async () => {
  const { suiteStages } = await import("../runner/runner.js");
  const stages = suiteStages("all");
  assert.deepEqual(stages, [{ args: ["--project=atlas"], workers: 4 }]);
});

test("suiteStages: catalogue membership resolves exact generic files", async () => {
  const { suiteStages } = await import("../runner/runner.js");
  const catalog = {
    suites: { daily: ["a", "b"] },
    scenarios: [
      {
        id: "a",
        suites: ["daily"],
        kind: "auto",
        sourceFile: "tests/web/a.spec.ts",
      },
      {
        id: "b",
        suites: ["daily"],
        kind: "auto",
        sourceFile: "tests/atlas/b.spec.ts",
      },
    ],
  };
  const stages = suiteStages("daily", catalog);
  assert.equal(stages.length, 1);
  assert.deepEqual(stages[0]?.args, [
    "tests/atlas/b.spec.ts",
    "tests/web/a.spec.ts",
  ]);
  assert.equal(stages[0]?.workers, 4);
});

test("control socket uses loopback in local mode and explicit all-interface binding for proxy", async () => {
  const { controlListenHost } = await import("../config.js");
  const { createServer } = await import("node:http");
  const host = controlListenHost(loadConfig({}));
  assert.equal(host, "127.0.0.1");
  assert.equal(
    controlListenHost(
      loadConfig({ QA_PANEL_ACCESS_MODE: "proxy", INTERNAL_SECRET: "test" }),
    ),
    "0.0.0.0",
  );
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  try {
    assert.equal(
      (server.address() as import("node:net").AddressInfo).address,
      "127.0.0.1",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Chromium launch options allow an operator-supplied local browser binary", async () => {
  const { chromiumLaunchOptions } = await import("../runner/browserLaunch.js");
  assert.deepEqual(chromiumLaunchOptions({}), { headless: true });
  assert.deepEqual(
    chromiumLaunchOptions({
      QA_BROWSER_EXECUTABLE_PATH: " /usr/bin/chromium ",
    }),
    { headless: true, executablePath: "/usr/bin/chromium" },
  );
  assert.deepEqual(chromiumLaunchOptions({ QA_BROWSER_EXECUTABLE_PATH: " " }), {
    headless: true,
  });
});

test("explicit container listen override preserves loopback defaults and validates addresses", async () => {
  const { controlListenHost } = await import("../config.js");
  assert.equal(
    controlListenHost(loadConfig({ QA_LISTEN_HOST: "0.0.0.0" })),
    "0.0.0.0",
  );
  assert.equal(
    controlListenHost(
      loadConfig({
        QA_PANEL_ACCESS_MODE: "proxy",
        INTERNAL_SECRET: "test",
        QA_LISTEN_HOST: "127.0.0.1",
      }),
    ),
    "127.0.0.1",
  );
  assert.throws(
    () => loadConfig({ QA_LISTEN_HOST: "some-host.example" }),
    /QA_LISTEN_HOST/,
  );
});

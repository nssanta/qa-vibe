import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const configURL = pathToFileURL(
  path.join(root, "packs/atlas-demo/source-v1/playwright.config.ts"),
).href;

function loadConfig(extra) {
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import config from ${JSON.stringify(configURL)}; console.log(JSON.stringify({use:config.use,timeout:config.timeout,expect:config.expect}));`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        QA_LOAD_ENV: "0",
        QA_LIST_ONLY: "1",
        E2E_BASE_URL: "http://127.0.0.1:38080",
        WEB_URL: "",
        QA_ENV: "local",
        QA_DEVICE: "Desktop Chrome",
        QA_BROWSER_ENGINE: "chromium",
        QA_BROWSER_CHANNEL: "",
        QA_BROWSER_EXECUTABLE_PATH: "",
        QA_AUTH_STORAGE_STATE: "",
        QA_BROWSER_LOCALE: "",
        QA_BROWSER_TIMEZONE: "",
        QA_BROWSER_USER_AGENT: "",
        QA_BROWSER_VIEWPORT: "",
        QA_BROWSER_NETWORK: "",
        ...extra,
      },
      encoding: "utf8",
    },
  );
}

test("the actual Atlas pack config propagates selected browser profile and auth state", () => {
  const result = loadConfig({
    QA_BROWSER_ENGINE: "firefox",
    QA_DEVICE: "Desktop Firefox",
    QA_BROWSER_VIEWPORT: "412x915",
    QA_BROWSER_LOCALE: "de-DE",
    QA_BROWSER_TIMEZONE: "Europe/Berlin",
    QA_BROWSER_USER_AGENT: "Synthetic QA agent",
    QA_AUTH_STORAGE_STATE: "/tmp/qa-synthetic-session.json",
    QA_TIMEOUT_TEST: "45000",
    QA_TIMEOUT_EXPECT: "1234",
    QA_BROWSER_NETWORK: "offline",
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.use.browserName, "firefox");
  assert.equal(config.use.baseURL, "http://127.0.0.1:38080");
  assert.equal(config.use.storageState, "/tmp/qa-synthetic-session.json");
  assert.deepEqual(config.use.viewport, { width: 412, height: 915 });
  assert.equal(config.use.locale, "de-DE");
  assert.equal(config.use.timezoneId, "Europe/Berlin");
  assert.equal(config.use.userAgent, "Synthetic QA agent");
  assert.equal(config.use.offline, true);
  assert.equal(config.timeout, 45000);
  assert.equal(config.expect.timeout, 1234);
});

test("Atlas pack defaults to an empty session and preserves device + browser overrides", () => {
  const result = loadConfig({
    QA_DEVICE: "iPhone 14",
    QA_BROWSER_ENGINE: "",
    QA_BROWSER_EXECUTABLE_PATH: "/tmp/qa-browser",
    QA_CUSTOM_STORAGE_STATE: "/tmp/ignored-ambient-session.json",
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.use.browserName, "webkit");
  assert.equal(config.use.isMobile, true);
  assert.deepEqual(config.use.storageState, { cookies: [], origins: [] });
  assert.deepEqual(config.use.launchOptions, {
    executablePath: "/tmp/qa-browser",
  });
});

test("Atlas pack fails closed on unsupported browser settings", () => {
  for (const extra of [
    { QA_BROWSER_ENGINE: "unsupported" },
    { QA_DEVICE: "not-a-device" },
    { QA_BROWSER_VIEWPORT: "invalid" },
    { QA_BROWSER_ENGINE: "firefox", QA_BROWSER_CHANNEL: "chrome" },
  ]) {
    const result = loadConfig(extra);
    assert.notEqual(result.status, 0);
  }
});

test("Atlas source uses the shared fixture that applies live frames and observation", async () => {
  const source = await readFile(
    path.join(root, "packs/atlas-demo/source-v1/tests/atlas.spec.ts"),
    "utf8",
  );
  assert.match(source, /from "@qa\/e2e\/fixtures"/);
  const fixture = await readFile(
    path.join(root, "packages/e2e/src/fixtures/web.ts"),
    "utf8",
  );
  assert.match(fixture, /withScreencast/);
  assert.match(fixture, /withObserver/);
  assert.match(fixture, /applyBrowserStateEnv/);
});

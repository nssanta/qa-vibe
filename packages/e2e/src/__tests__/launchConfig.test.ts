import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { browserLaunchOptions } from "../browserLaunch";

const e2eRoot = fileURLToPath(new URL("../../", import.meta.url));
function inspect(script: string, env: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: e2eRoot,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: process.env.PATH,
        QA_LOAD_ENV: "0",
        QA_ENV: "local",
        QA_AUTH_DIR: "/tmp/qa-e2e-unit-unused-auth",
        ...env,
      },
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}
const readConfig = `const { default: config } = await import('./playwright.config.ts'); console.log(JSON.stringify(config));`;

test("browser executable override is optional and trimmed", () => {
  assert.deepEqual(browserLaunchOptions({}), {});
  assert.deepEqual(
    browserLaunchOptions({ QA_BROWSER_EXECUTABLE_PATH: "  " }),
    {},
  );
  assert.deepEqual(
    browserLaunchOptions({ QA_BROWSER_EXECUTABLE_PATH: " /usr/bin/chromium " }),
    { executablePath: "/usr/bin/chromium" },
  );
});
for (const engine of ["chromium", "firefox"])
  test(`executable override follows selected ${engine} engine across the matrix`, () => {
    const result = inspect(readConfig, {
      QA_BROWSER_EXECUTABLE_PATH: `/opt/${engine}`,
      QA_BROWSER_ENGINE: engine,
      QA_PLATFORMS: "all",
    });
    for (const project of result.projects) {
      const actual =
        project.use.browserName ?? project.use.defaultBrowserType ?? "chromium";
      assert.deepEqual(
        project.use.launchOptions,
        actual === engine ? { executablePath: `/opt/${engine}` } : {},
        project.name,
      );
    }
  });
test("default config has local Atlas and one guest custom project, no auth bootstrap", () => {
  const result = inspect(readConfig);
  assert.deepEqual(
    result.projects.map((project: { name: string }) => project.name),
    ["atlas", "custom-guest"],
  );
  assert.equal(result.globalSetup, undefined);
  assert.equal(result.webServer.url, "http://127.0.0.1:4174");
  for (const project of result.projects)
    assert.deepEqual(project.use.storageState, { cookies: [], origins: [] });
});
test("custom-only guest ignores all unrelated saved states and never starts a server", () => {
  const result = inspect(readConfig, {
    QA_CUSTOM_ONLY: "1",
    QA_CUSTOM_AUTH_MODE: "guest",
    QA_CUSTOM_STORAGE_STATE: "/tmp/unselected.json",
    QA_AUTH_STORAGE_STATE: "/tmp/unrelated.json",
    QA_PLATFORMS: "all",
  });
  assert.deepEqual(
    result.projects.map((project: { name: string }) => project.name),
    ["custom-guest"],
  );
  assert.deepEqual(result.projects[0].use.storageState, {
    cookies: [],
    origins: [],
  });
  assert.equal(result.globalSetup, undefined);
  assert.equal(result.webServer, undefined);
});
test("authenticated custom config uses only the selected snapshot", () => {
  const result = inspect(readConfig, {
    QA_CUSTOM_ONLY: "1",
    QA_CUSTOM_AUTH_MODE: "login",
    QA_CUSTOM_STORAGE_STATE: "/tmp/selected.json",
  });
  assert.equal(result.projects[0].name, "custom-auth");
  assert.equal(result.projects[0].use.storageState, "/tmp/selected.json");
  assert.equal(result.globalSetup, undefined);
});
test("explicit target prevents starting the bundled fixture", () => {
  const result = inspect(readConfig, { E2E_BASE_URL: "http://127.0.0.1:9123" });
  assert.equal(result.webServer, undefined);
  assert.equal(result.projects[0].use.baseURL, "http://127.0.0.1:9123");
});
test("capture destination is isolated but never inherited by a run", () => {
  const result = inspect(
    `const config = await import('./src/config.ts'); console.log(JSON.stringify({ dir: config.authDir, path: config.captureStatePath }));`,
  );
  assert.equal(result.path, `${result.dir}/session.json`);
});
test("QA_LOAD_ENV=0 prevents reading local credentials", () => {
  const result = inspect(
    `import fs from 'node:fs'; const original = fs.readFileSync; let reads = 0; fs.readFileSync = function(path, ...args) { if (String(path).endsWith('/packages/e2e/.env')) { reads++; return 'WEB_URL=https://ignored.example.test'; } return original.call(this, path, ...args); }; const { urls } = await import('./src/config.ts'); console.log(JSON.stringify({ reads, web: urls.web }));`,
  );
  assert.equal(result.reads, 0);
  assert.equal(result.web, "http://127.0.0.1:4174");
});
test("capture module import cannot launch a login or call any endpoint", () => {
  const result = inspect(
    `let calls = 0; globalThis.fetch = async () => { calls++; throw new Error('Forbidden network'); }; const module = await import('./src/auth/captureSession.ts'); await new Promise(resolve => setImmediate(resolve)); console.log(JSON.stringify({ calls, helper: typeof module.captureBrowserSession }));`,
  );
  assert.equal(result.calls, 0);
  assert.equal(result.helper, "function");
});
test("dangerous generic steps are blocked before touching the browser", () => {
  const result = inspect(
    `const { executeStep } = await import('./src/templates/registry.ts'); let touches = 0; const page = new Proxy({}, { get() { touches++; throw new Error('Forbidden browser'); } }); const errors = []; for (const type of ['upload_asset','eval_js']) { try { await executeStep(page, { type }, { errors: [], downloads: [] }); } catch (error) { errors.push(error.message); } } console.log(JSON.stringify({ touches, errors }));`,
  );
  assert.equal(result.touches, 0);
  assert.equal(result.errors.length, 2);
  for (const error of result.errors)
    assert.match(error, /QA_ALLOW_(CREDIT_SPEND|DESTRUCTIVE)=1/);
});

test("built-in Atlas consumes its selected state while custom guest remains isolated", () => {
  const result = inspect(readConfig, {
    QA_AUTH_STORAGE_STATE: "/tmp/selected-atlas.json",
    QA_CUSTOM_AUTH_MODE: "guest",
    QA_BROWSER_LOCALE: "de-DE",
    QA_BROWSER_TIMEZONE: "Europe/Berlin",
  });
  assert.equal(
    result.projects.find(
      (project: { name: string }) => project.name === "atlas",
    ).use.storageState,
    "/tmp/selected-atlas.json",
  );
  assert.deepEqual(
    result.projects.find(
      (project: { name: string }) => project.name === "custom-guest",
    ).use.storageState,
    { cookies: [], origins: [] },
  );
  for (const project of result.projects) {
    assert.equal(project.use.locale, "de-DE");
    assert.equal(project.use.timezoneId, "Europe/Berlin");
  }
});

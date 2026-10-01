import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { browserLaunchOptions } from "../browserLaunch";

const e2eRoot = fileURLToPath(new URL("../../", import.meta.url));

// Only imports configuration/helpers. Never invokes Playwright, launches a
// browser, runs globalSetup, reads local credentials, or contacts any server.
function inspect(script: string, env: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: e2eRoot,
      encoding: "utf8",
      timeout: 10_000,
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

test("browser executable override is optional and trims surrounding whitespace", () => {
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

test("Chromium override applies to Chromium projects without corrupting other engines", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.config.ts');
    console.log(JSON.stringify({ use: config.use, projects: config.projects }));
  `,
    { QA_BROWSER_EXECUTABLE_PATH: "/usr/bin/chromium", QA_PLATFORMS: "all" },
  );
  assert.deepEqual(result.use.launchOptions, {
    executablePath: "/usr/bin/chromium",
  });
  for (const project of result.projects) {
    const engine =
      project.use.browserName ?? project.use.defaultBrowserType ?? "chromium";
    assert.deepEqual(
      project.use.launchOptions,
      engine === "chromium" ? { executablePath: "/usr/bin/chromium" } : {},
      project.name,
    );
  }
});

test("browser override follows the selected primary engine", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.config.ts');
    console.log(JSON.stringify(config.projects));
  `,
    {
      QA_BROWSER_EXECUTABLE_PATH: "/opt/firefox/firefox",
      QA_BROWSER_ENGINE: "firefox",
      QA_PLATFORMS: "all",
    },
  );
  for (const project of result) {
    const engine =
      project.use.browserName ?? project.use.defaultBrowserType ?? "chromium";
    assert.deepEqual(
      project.use.launchOptions,
      engine === "firefox" ? { executablePath: "/opt/firefox/firefox" } : {},
      project.name,
    );
  }
});

test("local Playwright config honors the same explicit browser executable", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.local.config.ts');
    console.log(JSON.stringify(config.use.launchOptions));
  `,
    { QA_BROWSER_EXECUTABLE_PATH: "/usr/bin/chromium" },
  );
  assert.deepEqual(result, { executablePath: "/usr/bin/chromium" });
});

test("QA_AUTH_DIR isolates every storage state destination", () => {
  const result = inspect(`
    const config = await import('./src/config.ts');
    console.log(JSON.stringify({ authDir: config.authDir, states: config.storageState }));
  `);
  assert.equal(result.authDir, "/tmp/qa-e2e-unit-unused-auth");
  assert.deepEqual(
    Object.values(result.states.tiers),
    ["free", "air", "plus", "pro"].map(
      (tier) => `${result.authDir}/tier-${tier}.json`,
    ),
  );
  for (const key of ["guest", "user", "admin"])
    assert.equal(result.states[key], `${result.authDir}/${key}.json`);
});

test("QA_LOAD_ENV=0 prevents even reading a local .env file", () => {
  const result = inspect(`
    import fs from 'node:fs';
    const original = fs.readFileSync;
    let dotenvReads = 0;
    fs.readFileSync = function(path, ...args) {
      if (String(path).endsWith('/packages/e2e/.env')) {
        dotenvReads++;
        return 'E2E_USER_EMAIL=should-not-load@example.test';
      }
      return original.call(this, path, ...args);
    };
    const { auth } = await import('./src/config.ts');
    console.log(JSON.stringify({ dotenvReads, email: auth.userEmail }));
  `);
  assert.equal(result.dotenvReads, 0);
  assert.notEqual(result.email, "should-not-load@example.test");
});

test("importing the auth capture helper cannot trigger CLI login", () => {
  const result = inspect(
    `
    let networkCalls = 0;
    globalThis.fetch = async () => { networkCalls++; throw new Error('Network forbidden in unit test'); };
    const module = await import('./src/auth/captureSession.ts');
    await new Promise(resolve => setImmediate(resolve));
    console.log(JSON.stringify({ networkCalls, helper: typeof module.passwordLoginCapture }));
  `,
    { E2E_CAPTURE_HEADED: "1" },
  );
  assert.equal(result.networkCalls, 0);
  assert.equal(result.helper, "function");
});

test("scenario safety skip is registered before setup hooks", () => {
  const result = inspect(
    `
    const { annotateScenario } = await import('./src/fixtures/scenario.ts');
    const calls = [];
    annotateScenario({
      skip: (condition, reason) => calls.push({ action: 'skip', condition, reason }),
      beforeEach: () => calls.push({ action: 'beforeEach' }),
    }, { id: 'unit.destructive', title: 'Unit', envPolicy: {}, destructive: true, requires: [] });
    console.log(JSON.stringify(calls));
  `,
    { QA_ENV: "prod" },
  );
  assert.equal(result[0].action, "skip");
  assert.equal(result[0].condition, true);
  assert.match(result[0].reason, /QA_ALLOW_DESTRUCTIVE=1/);
  assert.equal(result[1].action, "beforeEach");
});

test("custom DSL safety blocks known spending/mutations before accessing the browser", () => {
  const result = inspect(
    `
    const { executeStep } = await import('./src/templates/registry.ts');
    let pageTouches = 0;
    const page = new Proxy({}, { get() { pageTouches++; throw new Error('Browser forbidden in unit test'); } });
    const errors = [];
    for (const type of ['chat_ask', 'regenerate', 'reply_message', 'delete_chat', 'create_agent', 'upload_asset', 'eval_js']) {
      try { await executeStep(page, { type }, { errors: [], downloads: [] }); }
      catch (error) { errors.push(error.message); }
    }
    console.log(JSON.stringify({ pageTouches, errors }));
  `,
    { QA_ENV: "prod" },
  );
  assert.equal(result.pageTouches, 0);
  assert.equal(result.errors.length, 7);
  for (const error of result.errors)
    assert.match(error, /QA_ALLOW_(CREDIT_SPEND|DESTRUCTIVE)=1/);
});

test("custom-only config never inherits poisoned product auth or product setup", () => {
  const result = inspect(
    `
    import fs from 'node:fs';
    import os from 'node:os';
    import path from 'node:path';
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-custom-isolation-'));
    process.env.QA_AUTH_DIR = root;
    fs.writeFileSync(path.join(root, 'user.json'), JSON.stringify({
      cookies: [{ name: 'synthetic-product-token', value: 'unit-only' }],
      origins: [{ origin: 'https://product.example.test', localStorage: [{ name: 'poison', value: 'unit-only' }] }],
    }));
    fs.writeFileSync(path.join(root, 'capabilities.json'), JSON.stringify({ userAuth: true }));
    const original = fs.readFileSync;
    let capturedReads = 0;
    let setupImports = 0;
    let networkCalls = 0;
    fs.readFileSync = function(file, ...args) {
      if (String(file).startsWith(root + path.sep)) capturedReads++;
      if (String(file).endsWith('/src/global-setup.ts')) {
        setupImports++;
        throw new Error('Product setup import forbidden');
      }
      return original.call(this, file, ...args);
    };
    globalThis.fetch = async () => { networkCalls++; throw new Error('Network forbidden'); };
    try {
      const { default: config } = await import('./playwright.config.ts');
      console.log(JSON.stringify({
        projects: config.projects,
        hasGlobalSetup: config.globalSetup !== undefined,
        capturedReads, setupImports, networkCalls,
      }));
    } finally {
      fs.readFileSync = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  `,
    { QA_CUSTOM_ONLY: "1", QA_CUSTOM_STORAGE_STATE: "", QA_PLATFORMS: "all" },
  );
  assert.deepEqual(
    result.projects.map((project: { name: string }) => project.name),
    ["custom-auth"],
  );
  assert.deepEqual(result.projects[0].use.storageState, {
    cookies: [],
    origins: [],
  });
  assert.equal(result.hasGlobalSetup, false);
  assert.equal(result.capturedReads, 0);
  assert.equal(result.setupImports, 0);
  assert.equal(result.networkCalls, 0);
});

test("normal product config keeps its setup but custom auth still requires explicit state", () => {
  const result = inspect(`
    const { default: config } = await import('./playwright.config.ts');
    console.log(JSON.stringify({
      globalSetup: config.globalSetup,
      projects: config.projects.map(project => project.name),
      customState: config.projects.find(project => project.name === 'custom-auth').use.storageState,
    }));
  `);
  assert.equal(result.globalSetup, "./src/global-setup.ts");
  assert.ok(result.projects.includes("web-guest"));
  assert.ok(result.projects.includes("admin"));
  assert.deepEqual(result.customState, { cookies: [], origins: [] });
});

test("custom-only config honors an explicit selected snapshot without product setup", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.config.ts');
    console.log(JSON.stringify({
      globalSetup: config.globalSetup ?? null,
      state: config.projects[0].use.storageState,
      count: config.projects.length,
    }));
  `,
    {
      QA_CUSTOM_ONLY: "1",
      QA_CUSTOM_STORAGE_STATE: "/tmp/explicit-selected-session.json",
    },
  );
  assert.equal(result.count, 1);
  assert.equal(result.globalSetup, null);
  assert.equal(result.state, "/tmp/explicit-selected-session.json");
});

test("explicit custom guest mode ignores any inherited snapshot path", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.config.ts');
    const { customAuthMode } = await import('./src/customSession.ts');
    console.log(JSON.stringify({
      state: config.projects[0].use.storageState,
      annotation: { type: 'auth-mode', description: customAuthMode() },
    }));
  `,
    {
      QA_CUSTOM_ONLY: "1",
      QA_CUSTOM_AUTH_MODE: "guest",
      QA_CUSTOM_STORAGE_STATE: "/tmp/inherited-private-user.json",
    },
  );
  assert.deepEqual(result.state, { cookies: [], origins: [] });
  assert.deepEqual(result.annotation, {
    type: "auth-mode",
    description: "guest",
  });
});

test("explicit custom login reports selected Vault session independently of filename", () => {
  const result = inspect(
    `
    const { default: config } = await import('./playwright.config.ts');
    const { customAuthMode } = await import('./src/customSession.ts');
    console.log(JSON.stringify({
      state: config.projects[0].use.storageState,
      annotation: { type: 'auth-mode', description: customAuthMode() },
    }));
  `,
    {
      QA_CUSTOM_ONLY: "1",
      QA_CUSTOM_AUTH_MODE: "login",
      QA_CUSTOM_STORAGE_STATE: "/tmp/vault-session-1b9f8d.json",
    },
  );
  assert.equal(result.state, "/tmp/vault-session-1b9f8d.json");
  assert.deepEqual(result.annotation, {
    type: "auth-mode",
    description: "login",
  });
});

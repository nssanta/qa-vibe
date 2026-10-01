import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimeBrowserUse, runtimeTimeouts } from "../runtimeConfig";

test("generic runtime defaults to local Chromium with a fresh empty session", () => {
  const first = runtimeBrowserUse({});
  assert.equal(first.baseURL, "http://127.0.0.1:4174");
  assert.equal(first.browserName, "chromium");
  assert.equal(first.locale, "en-US");
  assert.equal(first.timezoneId, "UTC");
  assert.deepEqual(first.storageState, { cookies: [], origins: [] });
  assert.notEqual(first.storageState, runtimeBrowserUse({}).storageState);
});

test("only the explicit generic snapshot is consumed; custom/capture paths are separate", () => {
  assert.equal(
    runtimeBrowserUse({ QA_AUTH_STORAGE_STATE: " /tmp/selected.json " })
      .storageState,
    "/tmp/selected.json",
  );
  assert.deepEqual(
    runtimeBrowserUse({
      QA_AUTH_STORAGE_STATE: "",
      QA_CUSTOM_STORAGE_STATE: "/tmp/unrelated.json",
      QA_CAPTURE_OUT: "/tmp/captured.json",
      QA_AUTH_DIR: "/tmp/ambient",
    }).storageState,
    { cookies: [], origins: [] },
  );
});

test("device engine and context profile are applied before browser context creation", () => {
  const use = runtimeBrowserUse({
    E2E_BASE_URL: "http://127.0.0.1:5123",
    QA_DEVICE: "iPhone 14",
    QA_BROWSER_LOCALE: " fr-FR ",
    QA_BROWSER_TIMEZONE: " Europe/Paris ",
    QA_BROWSER_USER_AGENT: " FixtureBrowser/1 ",
    QA_BROWSER_VIEWPORT: "412x915",
    QA_BROWSER_NETWORK: "offline",
  });
  assert.equal(use.browserName, "webkit");
  assert.equal(use.baseURL, "http://127.0.0.1:5123");
  assert.equal(use.isMobile, true);
  assert.equal(use.locale, "fr-FR");
  assert.equal(use.timezoneId, "Europe/Paris");
  assert.equal(use.userAgent, "FixtureBrowser/1");
  assert.deepEqual(use.viewport, { width: 412, height: 915 });
  assert.equal(use.offline, true);
});

test("explicit engine/channel/launch override and timeouts are honored", () => {
  const use = runtimeBrowserUse({
    QA_BROWSER_ENGINE: "chromium",
    QA_BROWSER_CHANNEL: "chrome",
    QA_BROWSER_EXECUTABLE_PATH: "/opt/browser",
    QA_TIMEOUT_ACTION: "1234",
    QA_TIMEOUT_NAV: "5678",
  });
  assert.equal(use.browserName, "chromium");
  assert.equal(use.channel, "chrome");
  assert.deepEqual(use.launchOptions, { executablePath: "/opt/browser" });
  assert.equal(use.actionTimeout, 1234);
  assert.equal(use.navigationTimeout, 5678);
  assert.equal(
    runtimeBrowserUse({ QA_BROWSER_ENGINE: "firefox" }).browserName,
    "firefox",
  );
});

test("unsupported profile selections fail rather than silently running another browser", () => {
  for (const env of [
    { QA_DEVICE: "missing-device" },
    { QA_BROWSER_ENGINE: "unknown" },
    { QA_BROWSER_ENGINE: "firefox", QA_BROWSER_CHANNEL: "chrome" },
    { QA_BROWSER_VIEWPORT: "0x200" },
    { QA_BROWSER_VIEWPORT: "nonsense" },
  ])
    assert.throws(() => runtimeBrowserUse(env));
});

test("timeout overrides are shared and invalid values preserve safe defaults", () => {
  const defaults = runtimeTimeouts({});
  assert.equal(defaults.test, 90000);
  assert.equal(
    runtimeTimeouts({ QA_TIMEOUT_TEST: "120000", QA_TIMEOUT_EXPECT: "3000" })
      .expect,
    3000,
  );
  for (const value of ["", "0", "-1", "Infinity", "NaN"])
    assert.equal(
      runtimeTimeouts({ QA_TIMEOUT_TEST: value }).test,
      defaults.test,
    );
});

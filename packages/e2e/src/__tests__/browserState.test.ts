/**
 * Юнит-тесты состояния браузера из env (`../fixtures/browserState`).
 *
 * Запуск: `npm run test:unit --workspace @qa/e2e`.
 * `Page`/`BrowserContext`/CDP-клиент — фейковые: настоящий браузер тут не нужен.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import {
  applyBrowserStateEnv,
  parseNetworkProfile,
  resolveBrowserStateEnv,
} from "../fixtures/browserState";

// ── resolveBrowserStateEnv ──────────────────────────────────────────────────

test("resolveBrowserStateEnv: пустой env — все флаги выключены", () => {
  const env = resolveBrowserStateEnv({});
  assert.deepEqual(env, {
    clearCookies: false,
    clearCache: false,
    userAgent: "",
    locale: "",
    timezone: "",
    viewport: null,
    viewportInvalid: false,
    network: null,
    networkInvalid: false,
  });
});

test("resolveBrowserStateEnv: QA_BROWSER_CLEAR_COOKIES=1 включает clearCookies, другие значения — нет", () => {
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_COOKIES: "1" }).clearCookies,
    true,
  );
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_COOKIES: "0" }).clearCookies,
    false,
  );
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_COOKIES: "true" }).clearCookies,
    false,
  );
});

test("resolveBrowserStateEnv: QA_BROWSER_CLEAR_CACHE=1 включает clearCache, другие значения — нет", () => {
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_CACHE: "1" }).clearCache,
    true,
  );
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_CACHE: "0" }).clearCache,
    false,
  );
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_CACHE: "true" }).clearCache,
    false,
  );
});

test("resolveBrowserStateEnv: QA_BROWSER_VIEWPORT парсится в width/height", () => {
  assert.deepEqual(
    resolveBrowserStateEnv({ QA_BROWSER_VIEWPORT: "1280x800" }).viewport,
    { width: 1280, height: 800 },
  );
  assert.equal(
    resolveBrowserStateEnv({ QA_BROWSER_VIEWPORT: "1280x800" }).viewportInvalid,
    false,
  );
});

test("resolveBrowserStateEnv: нераспознанный QA_BROWSER_VIEWPORT — viewport=null, viewportInvalid=true", () => {
  const env = resolveBrowserStateEnv({ QA_BROWSER_VIEWPORT: "large" });
  assert.equal(env.viewport, null);
  assert.equal(env.viewportInvalid, true);
});

test("resolveBrowserStateEnv: значения триммятся, UA/locale/timezone читаются как есть", () => {
  const env = resolveBrowserStateEnv({
    QA_BROWSER_USER_AGENT: "  CustomUA/1.0 ",
    QA_BROWSER_LOCALE: " en-US ",
    QA_BROWSER_TIMEZONE: " America/New_York ",
  });
  assert.equal(env.userAgent, "CustomUA/1.0");
  assert.equal(env.locale, "en-US");
  assert.equal(env.timezone, "America/New_York");
});

// ── parseNetworkProfile / сеть в resolveBrowserStateEnv ─────────────────────

test("parseNetworkProfile: пусто → null, пресеты распознаются", () => {
  assert.equal(parseNetworkProfile(""), null);
  assert.deepEqual(parseNetworkProfile("offline"), {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const slow = parseNetworkProfile("slow-3g");
  assert.equal(slow?.offline, false);
  assert.equal(slow?.latency, 2000);
  assert.ok((slow?.downloadThroughput ?? 0) > 0);
  const fast = parseNetworkProfile("fast-3g");
  assert.ok(
    (fast?.downloadThroughput ?? 0) > (slow?.downloadThroughput ?? 0),
    "fast-3g быстрее slow-3g",
  );
});

test("parseNetworkProfile: кастомный JSON переводит килобиты/с в байты/с", () => {
  const c = parseNetworkProfile(
    '{"downloadKbps":800,"uploadKbps":400,"latencyMs":100}',
  );
  assert.deepEqual(c, {
    offline: false,
    latency: 100,
    downloadThroughput: 100_000, // 800 kbps → 100000 B/s
    uploadThroughput: 50_000, // 400 kbps → 50000 B/s
  });
});

test("parseNetworkProfile: мусор/отрицательные значения → null", () => {
  assert.equal(parseNetworkProfile("turbo"), null);
  assert.equal(parseNetworkProfile("{oops"), null);
  assert.equal(
    parseNetworkProfile('{"downloadKbps":-1,"uploadKbps":0,"latencyMs":0}'),
    null,
  );
});

test("resolveBrowserStateEnv: QA_BROWSER_NETWORK — пресет и невалид", () => {
  const ok = resolveBrowserStateEnv({ QA_BROWSER_NETWORK: "slow-3g" });
  assert.equal(ok.network?.latency, 2000);
  assert.equal(ok.networkInvalid, false);
  const bad = resolveBrowserStateEnv({ QA_BROWSER_NETWORK: "nonsense" });
  assert.equal(bad.network, null);
  assert.equal(bad.networkInvalid, true);
});

// ── applyBrowserStateEnv ─────────────────────────────────────────────────────

/** Фейковая страница: считает вызовы clearCookies/setViewportSize/newCDPSession. */
function fakePage() {
  const sent: Array<{ method: string; params?: unknown }> = [];
  let clearCookiesCalls = 0;
  let newCDPSessionCalls = 0;
  const context = {
    clearCookies: async () => {
      clearCookiesCalls += 1;
    },
    newCDPSession: async () => {
      newCDPSessionCalls += 1;
      return {
        send: async (method: string, params?: unknown) => {
          sent.push({ method, params });
          return {};
        },
      };
    },
  };
  let viewport: { width: number; height: number } | undefined;
  const page = {
    context: () => context,
    setViewportSize: async (v: { width: number; height: number }) => {
      viewport = v;
    },
  } as unknown as Page;

  return {
    page,
    sent,
    get clearCookiesCalls() {
      return clearCookiesCalls;
    },
    get newCDPSessionCalls() {
      return newCDPSessionCalls;
    },
    get viewport() {
      return viewport;
    },
  };
}

test("applyBrowserStateEnv: ничего не задано — ни один вызов не делается", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(fake.page, "chromium", resolveBrowserStateEnv({}));
  assert.equal(fake.clearCookiesCalls, 0);
  assert.equal(fake.newCDPSessionCalls, 0);
  assert.equal(fake.viewport, undefined);
});

test("applyBrowserStateEnv: clearCookies=true вызывает context.clearCookies()", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_COOKIES: "1" }),
  );
  assert.equal(fake.clearCookiesCalls, 1);
});

test("applyBrowserStateEnv: clearCache=true в chromium шлёт Network.clearBrowserCache через CDP", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_CACHE: "1" }),
  );
  assert.equal(fake.newCDPSessionCalls, 1);
  assert.deepEqual(fake.sent, [
    { method: "Network.clearBrowserCache", params: undefined },
  ]);
});

test("applyBrowserStateEnv: clearCache вне chromium — CDP-сессия НЕ открывается (только предупреждение)", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "firefox",
    resolveBrowserStateEnv({ QA_BROWSER_CLEAR_CACHE: "1" }),
  );
  assert.equal(fake.newCDPSessionCalls, 0);
  assert.equal(fake.clearCookiesCalls, 0);
});

test("applyBrowserStateEnv: viewport применяется через page.setViewportSize()", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({ QA_BROWSER_VIEWPORT: "1280x800" }),
  );
  assert.deepEqual(fake.viewport, { width: 1280, height: 800 });
});

test("applyBrowserStateEnv: невалидный viewport не применяется (не роняет вызов)", async () => {
  const fake = fakePage();
  await assert.doesNotReject(
    applyBrowserStateEnv(
      fake.page,
      "chromium",
      resolveBrowserStateEnv({ QA_BROWSER_VIEWPORT: "huge" }),
    ),
  );
  assert.equal(fake.viewport, undefined);
});

test("applyBrowserStateEnv: userAgent в chromium открывает CDP-сессию и шлёт Network.setUserAgentOverride", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({ QA_BROWSER_USER_AGENT: "CustomUA/1.0" }),
  );
  assert.equal(fake.newCDPSessionCalls, 1);
  assert.deepEqual(fake.sent, [
    {
      method: "Network.setUserAgentOverride",
      params: { userAgent: "CustomUA/1.0" },
    },
  ]);
});

test("applyBrowserStateEnv: userAgent вне chromium — CDP-сессия НЕ открывается", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "firefox",
    resolveBrowserStateEnv({ QA_BROWSER_USER_AGENT: "CustomUA/1.0" }),
  );
  assert.equal(fake.newCDPSessionCalls, 0);
});

test("applyBrowserStateEnv: network в chromium шлёт Network.emulateNetworkConditions", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({ QA_BROWSER_NETWORK: "offline" }),
  );
  assert.equal(fake.newCDPSessionCalls, 1);
  assert.deepEqual(fake.sent, [
    {
      method: "Network.emulateNetworkConditions",
      params: {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      },
    },
  ]);
});

test("applyBrowserStateEnv: network вне chromium — CDP-сессия НЕ открывается", async () => {
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "firefox",
    resolveBrowserStateEnv({ QA_BROWSER_NETWORK: "slow-3g" }),
  );
  assert.equal(fake.newCDPSessionCalls, 0);
});

test("applyBrowserStateEnv: locale/timezone не трогают page — нет соответствующего API", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "log", (...args: unknown[]) => {
    logs.push(args);
  });
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "chromium",
    resolveBrowserStateEnv({
      QA_BROWSER_LOCALE: "en-US",
      QA_BROWSER_TIMEZONE: "America/New_York",
    }),
  );
  assert.equal(fake.clearCookiesCalls, 0);
  assert.equal(fake.newCDPSessionCalls, 0);
  assert.ok(
    logs.some((args) => String(args[0]).includes("QA_BROWSER_LOCALE")),
    "должен залогировать, что locale не применён",
  );
});

test("shared runtime context profile avoids duplicate CDP overrides and misleading warnings", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "log", (...args: unknown[]) => {
    logs.push(args);
  });
  const fake = fakePage();
  await applyBrowserStateEnv(
    fake.page,
    "webkit",
    resolveBrowserStateEnv({
      QA_BROWSER_USER_AGENT: "FixtureBrowser/1",
      QA_BROWSER_LOCALE: "fr-FR",
      QA_BROWSER_TIMEZONE: "Europe/Paris",
      QA_BROWSER_NETWORK: "offline",
    }),
    true,
  );
  assert.equal(fake.newCDPSessionCalls, 0);
  assert.equal(logs.length, 0);
});

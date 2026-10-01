/**
 * Юнит-тесты пробинга живости сессии: чистая логика {@link probeSessionAlive}
 * (ветвление по роли) + HTTP-ручка `POST /vault/sessions/:id/probe`
 * (найдена/не найдена, кука есть/нет, шлюз сконфигурирован/нет).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import {
  buildGatewayCookieHeader,
  probeSessionAlive,
} from "../vault/gatewayProbe.js";
import { gatewayTargetFromEnv } from "../vault/gatewayTarget.js";
import { FakeCollection } from "./fakeMongo.js";

/** Тестовый ключ vault: 64 hex-символа = 32 байта. */
const KEY = "0".repeat(64);

// ── probeSessionAlive: чистое ветвление по роли/статусу ────────────────────────

test("probeSessionAlive: роль не guest → alive=true", async () => {
  const result = await probeSessionAlive(
    {
      apiUrl: "https://api.example.com/gateway/api/v1",
      webUrl: "https://web.example.com",
    },
    "cookie-value",
    (async () =>
      new Response(JSON.stringify({ role: "user" }), {
        status: 200,
      })) as unknown as typeof fetch,
  );
  assert.deepEqual(result, { alive: true, role: "user" });
});

test("probeSessionAlive: роль guest → alive=false", async () => {
  const result = await probeSessionAlive(
    {
      apiUrl: "https://api.example.com/gateway/api/v1",
      webUrl: "https://web.example.com",
    },
    "cookie-value",
    (async () =>
      new Response(JSON.stringify({ user: { role: "guest" } }), {
        status: 200,
      })) as unknown as typeof fetch,
  );
  assert.deepEqual(result, { alive: false, role: "guest" });
});

test("probeSessionAlive: 401 (кука отвергнута) → alive=false, без role", async () => {
  const result = await probeSessionAlive(
    {
      apiUrl: "https://api.example.com/gateway/api/v1",
      webUrl: "https://web.example.com",
    },
    "cookie-value",
    (async () => new Response("", { status: 401 })) as unknown as typeof fetch,
  );
  assert.deepEqual(result, { alive: false });
});

test("probeSessionAlive: 5xx (сбой шлюза) → бросает (это «проверить не удалось», а не «сессия мертва»)", async () => {
  await assert.rejects(
    probeSessionAlive(
      {
        apiUrl: "https://api.example.com/gateway/api/v1",
        webUrl: "https://web.example.com",
      },
      "cookie-value",
      (async () =>
        new Response("boom", { status: 503 })) as unknown as typeof fetch,
    ),
  );
});

test("probeSessionAlive: запрос идёт на /private/api/v1 с готовым Cookie-заголовком и Origin", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  await probeSessionAlive(
    {
      apiUrl: "https://api.example.com/gateway/api/v1",
      webUrl: "https://web.example.com",
    },
    "maracuya_chat_session=tok123; _ym_uid=1",
    (async (url: string, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ role: "user" }), { status: 200 });
    }) as unknown as typeof fetch,
  );
  assert.equal(
    seenUrl,
    "https://api.example.com/gateway/private/api/v1/users/me",
  );
  assert.equal(seenHeaders.Cookie, "maracuya_chat_session=tok123; _ym_uid=1");
  assert.equal(seenHeaders.Origin, "https://web.example.com");
});

test("buildGatewayCookieHeader: шлёт ВСЕ домен-куки шлюза, отсекает чужой домен (yandex)", () => {
  const target = {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  };
  const state = JSON.stringify({
    cookies: [
      { name: "maracuya_chat_session", value: "abc", domain: ".maracuya.dev" },
      { name: "_ym_uid", value: "111", domain: ".maracuya.dev" },
      { name: "yandexuid", value: "999", domain: ".yandex.ru" },
    ],
    origins: [],
  });
  // Сессионная кука называется maracuya_chat_session (не maracuya_session) —
  // именно поэтому отбор по имени давал ложную «протухла»; шлём все свои куки.
  assert.equal(
    buildGatewayCookieHeader(state, target),
    "maracuya_chat_session=abc; _ym_uid=111",
  );
});

test("buildGatewayCookieHeader: host-only кука веб-хоста (chat.*) включается в пробинг api.* (код-ревью FIX6)", () => {
  const target = {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  };
  const state = JSON.stringify({
    // Host-only кука: домен = ТОЧНЫЙ хост, на котором её поставили (chat.*),
    // без ведущей точки — раньше отбрасывалась при отборе только по api-хосту.
    cookies: [
      {
        name: "maracuya_chat_session",
        value: "abc",
        domain: "chat.maracuya.dev",
      },
    ],
    origins: [],
  });
  assert.equal(
    buildGatewayCookieHeader(state, target),
    "maracuya_chat_session=abc",
  );
});

test("buildGatewayCookieHeader: нет подходящих кук / битый JSON → null", () => {
  const target = {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  };
  assert.equal(
    buildGatewayCookieHeader(
      JSON.stringify({ cookies: [], origins: [] }),
      target,
    ),
    null,
  );
  assert.equal(buildGatewayCookieHeader("не json", target), null);
});

// ── gatewayTargetFromEnv ────────────────────────────────────────────────────────

test("gatewayTargetFromEnv: встроенные стенды резолвятся, неизвестный без env-оверрайда → null", () => {
  assert.ok(gatewayTargetFromEnv("dev", {}));
  assert.ok(gatewayTargetFromEnv("prod", {}));
  assert.equal(gatewayTargetFromEnv("staging", {}), null);
  assert.deepEqual(
    gatewayTargetFromEnv("staging", {
      QA_GATEWAY_API_URL_STAGING: "https://api.staging/gateway/api/v1",
      QA_GATEWAY_WEB_URL_STAGING: "https://staging.example.com",
    }),
    {
      apiUrl: "https://api.staging/gateway/api/v1",
      webUrl: "https://staging.example.com",
    },
  );
});

// ── HTTP-ручка POST /vault/sessions/:id/probe ───────────────────────────────────

function makeStoreWithVault(): {
  store: Store;
  vault: Vault;
  sessions: FakeCollection;
} {
  const sessions = new FakeCollection();
  const store = {
    vaultSessions: sessions,
    vaultAccounts: new FakeCollection(),
  } as unknown as Store;
  return { store, vault: new Vault(store, KEY), sessions };
}

async function startApi(
  store: Store,
  vault: Vault,
  fetchImpl?: typeof fetch,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault,
      live: new LiveHub(),
      ...(fetchImpl ? { fetchImpl } : {}),
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("POST /vault/sessions/:id/probe: несуществующая сессия → 404", async () => {
  const { store, vault } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/vault/sessions/507f1f77bcf86cd799439011/probe`,
      { method: "POST" },
    );
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions/:id/probe: живая сессия (role!=guest) → alive=true, обновляет lastProbeAt/lastOkAt", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const state = JSON.stringify({
    cookies: [{ name: "maracuya_session", value: "tok-abc" }],
    origins: [],
  });
  const id = await vault.saveSession("dev", "user", "u@x.io", state);
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ role: "user" }), {
      status: 200,
    })) as unknown as typeof fetch;
  const api = await startApi(store, vault, fetchImpl);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/vault/sessions/${id}/probe`, {
      method: "POST",
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { alive: boolean; role?: string };
    assert.deepEqual(body, { alive: true, role: "user" });

    const doc = sessions.docs.find((d) => String(d._id) === id);
    assert.equal(doc?.invalid, false);
    assert.ok(doc?.lastProbeAt instanceof Date);
    assert.ok(doc?.lastOkAt instanceof Date);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions/:id/probe: гостевая роль → alive=false, сессия помечается invalid", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const state = JSON.stringify({
    cookies: [{ name: "maracuya_session", value: "tok-abc" }],
    origins: [],
  });
  const id = await vault.saveSession("dev", "user", "u@x.io", state);
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ role: "guest" }), {
      status: 200,
    })) as unknown as typeof fetch;
  const api = await startApi(store, vault, fetchImpl);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/vault/sessions/${id}/probe`, {
      method: "POST",
    });
    const body = (await res.json()) as { alive: boolean };
    assert.equal(body.alive, false);
    const doc = sessions.docs.find((d) => String(d._id) === id);
    assert.equal(doc?.invalid, true);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions/:id/probe: сбой шлюза (5xx) → 502, сессия НЕ помечается invalid", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const state = JSON.stringify({
    cookies: [{ name: "maracuya_session", value: "tok-abc" }],
    origins: [],
  });
  const id = await vault.saveSession("dev", "user", "u@x.io", state);
  const fetchImpl = (async () =>
    new Response("boom", { status: 500 })) as unknown as typeof fetch;
  const api = await startApi(store, vault, fetchImpl);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/vault/sessions/${id}/probe`, {
      method: "POST",
    });
    assert.equal(res.status, 502);
    // Транзиентный сбой шлюза НЕ должен убивать заведомо рабочую сессию.
    const doc = sessions.docs.find((d) => String(d._id) === id);
    assert.notEqual(doc?.invalid, true);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions/:id/probe: storageState без cookie maracuya_session → alive=false, invalid, БЕЗ сетевого запроса", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const state = JSON.stringify({ cookies: [], origins: [] });
  const id = await vault.saveSession("dev", "user", "u@x.io", state);
  let fetchCalled = false;
  const fetchImpl = (async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ role: "user" }), { status: 200 });
  }) as unknown as typeof fetch;
  const api = await startApi(store, vault, fetchImpl);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/vault/sessions/${id}/probe`, {
      method: "POST",
    });
    const body = (await res.json()) as { alive: boolean };
    assert.equal(body.alive, false);
    assert.equal(fetchCalled, false);
    const doc = sessions.docs.find((d) => String(d._id) === id);
    assert.equal(doc?.invalid, true);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions/:id/probe: несконфигурированное окружение → 503", async () => {
  const { store, vault } = makeStoreWithVault();
  const state = JSON.stringify({
    cookies: [{ name: "maracuya_session", value: "tok-abc" }],
    origins: [],
  });
  const id = await vault.saveSession("unknown-env", "user", "u@x.io", state);
  const api = await startApi(store, vault);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/vault/sessions/${id}/probe`, {
      method: "POST",
    });
    assert.equal(res.status, 503);
  } finally {
    await api.close();
  }
});

/**
 * Юнит-тесты расширенных полей HTTP-ручек `PUT /vault/accounts` и
 * `POST /vault/sessions` (метаданные менеджера сессий: service/plan/groupId/
 * label/authMethod/oauthProvider/status и name/label/authMethod/service/
 * expiresAt/domains соответственно).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { ObjectId } from "mongodb";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

const KEY = "0".repeat(64);

function makeStoreWithVault(): {
  store: Store;
  vault: Vault;
  accounts: FakeCollection;
  sessions: FakeCollection;
} {
  const accounts = new FakeCollection();
  const sessions = new FakeCollection();
  const store = {
    vaultAccounts: accounts,
    vaultSessions: sessions,
  } as unknown as Store;
  return { store, vault: new Vault(store, KEY), accounts, sessions };
}

/** То же, что makeStoreWithVault(), + projects/settings (нужны POST .../copy). */
function makeStoreWithVaultAndProjects(): {
  store: Store;
  vault: Vault;
  accounts: FakeCollection;
  sessions: FakeCollection;
  projects: FakeCollection;
} {
  const accounts = new FakeCollection();
  const sessions = new FakeCollection();
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const store = {
    vaultAccounts: accounts,
    vaultSessions: sessions,
    projects,
    settings,
  } as unknown as Store;
  return { store, vault: new Vault(store, KEY), accounts, sessions, projects };
}

async function startApi(
  store: Store,
  vault: Vault,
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

async function req(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

test("PUT /vault/accounts: пробрасывает расширенные поля менеджера сессий", async () => {
  const { store, vault, accounts } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      secret: "p@ss",
      service: "example-web",
      plan: "pro",
      groupId: "507f1f77bcf86cd799439011",
      label: "Основной QA",
      authMethod: "oauth",
      oauthProvider: "yandex",
      status: "active",
    });
    assert.equal(res.status, 200);
    const doc = accounts.docs[0];
    assert.equal(doc?.service, "example-web");
    assert.equal(doc?.plan, "pro");
    assert.equal(doc?.groupId, "507f1f77bcf86cd799439011");
    assert.equal(doc?.label, "Основной QA");
    assert.equal(doc?.authMethod, "oauth");
    assert.equal(doc?.oauthProvider, "yandex");
    assert.equal(doc?.status, "active");
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions: пробрасывает name/label/authMethod/service/expiresAt/domains", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await req(`${api.url}/api/v1/qa/vault/sessions`, "POST", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      storageState: { cookies: [], origins: [] },
      name: "second",
      label: "Второй аккаунт",
      authMethod: "otp",
      service: "example-web",
      expiresAt: "2030-01-01T00:00:00.000Z",
      domains: ["chat.atlas.example.test", "admin-panel.atlas.example.test"],
    });
    assert.equal(res.status, 201);
    const doc = sessions.docs[0];
    assert.equal(doc?.name, "second");
    assert.equal(doc?.label, "Второй аккаунт");
    assert.equal(doc?.authMethod, "otp");
    assert.equal(doc?.service, "example-web");
    assert.ok(doc?.expiresAt instanceof Date);
    assert.deepEqual(doc?.domains, [
      "chat.atlas.example.test",
      "admin-panel.atlas.example.test",
    ]);
  } finally {
    await api.close();
  }
});

test("POST /vault/sessions: без name → сохраняется как основная сессия (name='')", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await req(`${api.url}/api/v1/qa/vault/sessions`, "POST", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      storageState: { cookies: [], origins: [] },
    });
    assert.equal(res.status, 201);
    assert.equal(sessions.docs[0]?.name, "");
  } finally {
    await api.close();
  }
});

test("DELETE /vault/accounts: удаляет существующий аккаунт (200 ok:true)", async () => {
  const { store, vault, accounts } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
    });
    assert.equal(accounts.docs.length, 1);
    const res = await req(`${api.url}/api/v1/qa/vault/accounts`, "DELETE", {
      env: "dev",
      role: "user",
      email: "u@x.io",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(accounts.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("DELETE /vault/accounts: несуществующий → 404 ok:false", async () => {
  const { store, vault } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await req(`${api.url}/api/v1/qa/vault/accounts`, "DELETE", {
      env: "dev",
      role: "user",
      email: "nope@x.io",
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.ok, false);
  } finally {
    await api.close();
  }
});

test("DELETE /vault/accounts: невалидная роль → 400", async () => {
  const { store, vault } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    const res = await req(`${api.url}/api/v1/qa/vault/accounts`, "DELETE", {
      env: "dev",
      role: "superuser",
      email: "u@x.io",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

// ── POST /vault/accounts/:id/copy (задача #18, copy-to-project) ────────────

test("GET /vault/accounts: отдаёт id аккаунта (нужен панели для copy)", async () => {
  const { store, vault } = makeStoreWithVault();
  const api = await startApi(store, vault);
  try {
    await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      secret: "p@ss",
    });
    const res = await req(`${api.url}/api/v1/qa/vault/accounts`, "GET");
    const list = res.json.accounts as { id?: string; email: string }[];
    assert.equal(list.length, 1);
    assert.ok(list[0]?.id, "id проброшен в ответе");
  } finally {
    await api.close();
  }
});

test("POST /vault/accounts/:id/copy: копирует аккаунт (+сессии) в целевой проект (201)", async () => {
  const ctx = makeStoreWithVaultAndProjects();
  const api = await startApi(ctx.store, ctx.vault);
  try {
    await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      secret: "p@ss",
    });
    await req(`${api.url}/api/v1/qa/vault/sessions`, "POST", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      storageState: { cookies: [], origins: [] },
    });
    const list = await req(`${api.url}/api/v1/qa/vault/accounts`, "GET");
    const accountId = (list.json.accounts as { id: string }[])[0]!.id;

    const targetProjectId = new ObjectId();
    await ctx.projects.insertOne({
      _id: targetProjectId,
      name: "Целевой",
      createdAt: new Date(),
      targets: [],
    });

    const res = await req(
      `${api.url}/api/v1/qa/vault/accounts/${accountId}/copy`,
      "POST",
      { toProjectId: String(targetProjectId) },
    );
    assert.equal(res.status, 201);
    assert.ok(res.json.accountId);
    assert.equal(res.json.copiedSessions, 1);
  } finally {
    await api.close();
  }
});

test("POST /vault/accounts/:id/copy: отсутствующий/невалидный toProjectId → 400", async () => {
  const ctx = makeStoreWithVaultAndProjects();
  const api = await startApi(ctx.store, ctx.vault);
  try {
    await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
    });
    const list = await req(`${api.url}/api/v1/qa/vault/accounts`, "GET");
    const accountId = (list.json.accounts as { id: string }[])[0]!.id;

    const noBody = await req(
      `${api.url}/api/v1/qa/vault/accounts/${accountId}/copy`,
      "POST",
      {},
    );
    assert.equal(noBody.status, 400);

    const badId = await req(
      `${api.url}/api/v1/qa/vault/accounts/${accountId}/copy`,
      "POST",
      { toProjectId: "not-an-id" },
    );
    assert.equal(badId.status, 400);
  } finally {
    await api.close();
  }
});

test("POST /vault/accounts/:id/copy: несуществующий целевой проект → 404", async () => {
  const ctx = makeStoreWithVaultAndProjects();
  const api = await startApi(ctx.store, ctx.vault);
  try {
    await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      env: "dev",
      role: "user",
      email: "u@x.io",
    });
    const list = await req(`${api.url}/api/v1/qa/vault/accounts`, "GET");
    const accountId = (list.json.accounts as { id: string }[])[0]!.id;

    const res = await req(
      `${api.url}/api/v1/qa/vault/accounts/${accountId}/copy`,
      "POST",
      { toProjectId: new ObjectId().toHexString() },
    );
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

test("POST /vault/accounts/:id/copy: несуществующий аккаунт → 404", async () => {
  const ctx = makeStoreWithVaultAndProjects();
  const api = await startApi(ctx.store, ctx.vault);
  try {
    const targetProjectId = new ObjectId();
    await ctx.projects.insertOne({
      _id: targetProjectId,
      name: "Целевой",
      createdAt: new Date(),
      targets: [],
    });
    const res = await req(
      `${api.url}/api/v1/qa/vault/accounts/${new ObjectId().toHexString()}/copy`,
      "POST",
      { toProjectId: String(targetProjectId) },
    );
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

test("account metadata supports arbitrary bounded plan/provider labels and rejects unsupported methods", async () => {
  const { store, vault, accounts } = makeStoreWithVault();
  const api = await startApi(store, vault);
  const base = { env: "staging", role: "user", email: "fixture@example.test" };
  try {
    const valid = await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
      ...base,
      plan: "Enterprise sandbox",
      oauthProvider: "Example SSO",
      authMethod: "oauth",
    });
    assert.equal(valid.status, 200);
    assert.equal(accounts.docs[0]?.plan, "Enterprise sandbox");
    assert.equal(accounts.docs[0]?.oauthProvider, "Example SSO");
    for (const bad of [
      { plan: "x".repeat(81) },
      { oauthProvider: 42 },
      { authMethod: "unsupported-method" },
    ]) {
      const result = await req(`${api.url}/api/v1/qa/vault/accounts`, "PUT", {
        ...base,
        ...bad,
      });
      assert.equal(result.status, 400);
    }
    const result = await req(`${api.url}/api/v1/qa/vault/sessions`, "POST", {
      ...base,
      authMethod: "unsupported-method",
      storageState: { cookies: [], origins: [] },
    });
    assert.equal(result.status, 400);
  } finally {
    await api.close();
  }
});

test("removed session probe endpoint cannot transmit cookies or mutate a saved session", async () => {
  const { store, vault, sessions } = makeStoreWithVault();
  const id = await vault.saveSession(
    "local",
    "user",
    "fixture@example.test",
    JSON.stringify({
      cookies: [
        { name: "fixture", value: "synthetic", domain: "example.test" },
      ],
      origins: [],
    }),
  );
  const before = JSON.stringify(sessions.docs);
  const api = await startApi(store, vault);
  try {
    const result = await req(
      `${api.url}/api/v1/qa/vault/sessions/${id}/probe`,
      "POST",
      {},
    );
    assert.equal(result.status, 404);
    assert.equal(JSON.stringify(sessions.docs), before);
  } finally {
    await api.close();
  }
});

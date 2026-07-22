/** Юнит-тесты папок тестовых аккаунтов (account-groups) + перемещение аккаунта. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

function makeStore(): {
  store: Store;
  accountGroups: FakeCollection;
  vaultAccounts: FakeCollection;
} {
  const accountGroups = new FakeCollection();
  const vaultAccounts = new FakeCollection();
  const store = {
    accountGroups,
    vaultAccounts,
  } as unknown as Store;
  return { store, accountGroups, vaultAccounts };
}

async function startApi(
  store: Store,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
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

test("account-groups: CRUD + дубль имени → 409", async () => {
  const { store, accountGroups } = makeStore();
  const api = await startApi(store);
  try {
    const c = await req(`${api.url}/api/v1/qa/account-groups`, "POST", {
      name: "Яндекс-аккаунты",
    });
    assert.equal(c.status, 201);
    const id = (c.json.group as { _id: string })._id;

    const dup = await req(`${api.url}/api/v1/qa/account-groups`, "POST", {
      name: "Яндекс-аккаунты",
    });
    assert.equal(dup.status, 409);

    const upd = await req(
      `${api.url}/api/v1/qa/account-groups/${id}`,
      "PUT",
      { name: "Переименовано" },
    );
    assert.equal(upd.status, 200);
    assert.equal((upd.json.group as { name: string }).name, "Переименовано");

    const list = await req(`${api.url}/api/v1/qa/account-groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    const del = await req(
      `${api.url}/api/v1/qa/account-groups/${id}`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(accountGroups.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("account-groups: PUT/DELETE невалидный id → 400, отсутствующая группа → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const badPut = await req(
      `${api.url}/api/v1/qa/account-groups/not-an-id`,
      "PUT",
      { name: "X" },
    );
    assert.equal(badPut.status, 400);

    const badDel = await req(
      `${api.url}/api/v1/qa/account-groups/not-an-id`,
      "DELETE",
    );
    assert.equal(badDel.status, 400);

    const missingDel = await req(
      `${api.url}/api/v1/qa/account-groups/507f1f77bcf86cd799439011`,
      "DELETE",
    );
    assert.equal(missingDel.status, 404);
  } finally {
    await api.close();
  }
});

test("account-groups/move: перекладывает аккаунт в папку и обратно в корень", async () => {
  const { store, vaultAccounts } = makeStore();
  await vaultAccounts.insertOne({
    env: "dev",
    role: "user",
    email: "u@x.io",
    updatedAt: new Date(),
  });
  const api = await startApi(store);
  try {
    const grp = await req(`${api.url}/api/v1/qa/account-groups`, "POST", {
      name: "Папка",
    });
    const groupId = (grp.json.group as { _id: string })._id;

    const moved = await req(
      `${api.url}/api/v1/qa/account-groups/move`,
      "POST",
      { env: "dev", role: "user", email: "u@x.io", groupId },
    );
    assert.equal(moved.status, 200);
    assert.equal(moved.json.groupId, groupId);
    assert.equal(vaultAccounts.docs[0]?.groupId, groupId);

    // groupId=null → возврат в корень (groupId="").
    const back = await req(`${api.url}/api/v1/qa/account-groups/move`, "POST", {
      env: "dev",
      role: "user",
      email: "u@x.io",
      groupId: null,
    });
    assert.equal(back.status, 200);
    assert.equal(back.json.groupId, null);
    assert.equal(vaultAccounts.docs[0]?.groupId, "");
  } finally {
    await api.close();
  }
});

test("account-groups/move: невалидная роль → 400, несуществующая группа → 404, несуществующий аккаунт → 404", async () => {
  const { store, vaultAccounts } = makeStore();
  await vaultAccounts.insertOne({
    env: "dev",
    role: "user",
    email: "u@x.io",
    updatedAt: new Date(),
  });
  const api = await startApi(store);
  try {
    const badRole = await req(
      `${api.url}/api/v1/qa/account-groups/move`,
      "POST",
      { env: "dev", role: "superadmin", email: "u@x.io" },
    );
    assert.equal(badRole.status, 400);

    const noGroup = await req(
      `${api.url}/api/v1/qa/account-groups/move`,
      "POST",
      {
        env: "dev",
        role: "user",
        email: "u@x.io",
        groupId: "507f1f77bcf86cd799439011",
      },
    );
    assert.equal(noGroup.status, 404);

    const noAccount = await req(
      `${api.url}/api/v1/qa/account-groups/move`,
      "POST",
      { env: "dev", role: "user", email: "nobody@x.io" },
    );
    assert.equal(noAccount.status, 404);
  } finally {
    await api.close();
  }
});

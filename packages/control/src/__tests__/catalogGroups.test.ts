/** Юнит-тесты пользовательских папок каталога, move/copy/copy-builtin. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  catalogGroups: FakeCollection;
  customScenarios: FakeCollection;
} {
  const catalogGroups = new FakeCollection();
  const customScenarios = new FakeCollection();
  const store = {
    catalogGroups,
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
  } as unknown as Store;
  return { store, catalogGroups, customScenarios };
}

async function startApi(
  store: Store,
  catalogPath = "/nonexistent/catalog.json",
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath,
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

test("catalog-groups: CRUD + дубль имени → 409", async () => {
  const { store, catalogGroups } = makeStore();
  const api = await startApi(store);
  try {
    const c = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Мои чаты",
    });
    assert.equal(c.status, 201);
    const id = (c.json.group as { _id: string })._id;

    const dup = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Мои чаты",
    });
    assert.equal(dup.status, 409);

    const upd = await req(`${api.url}/api/v1/qa/catalog-groups/${id}`, "PUT", {
      name: "Переименовано",
    });
    assert.equal(upd.status, 200);
    assert.equal((upd.json.group as { name: string }).name, "Переименовано");

    const list = await req(`${api.url}/api/v1/qa/catalog-groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    const del = await req(
      `${api.url}/api/v1/qa/catalog-groups/${id}`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(catalogGroups.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("catalog-groups/move: перекладывает custom-сценарий в группу и обратно", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Тест",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const scenarioId = (created.json.scenario as { id: string }).id;

    const grp = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Папка",
    });
    const groupId = (grp.json.group as { _id: string })._id;

    const moved = await req(
      `${api.url}/api/v1/qa/catalog-groups/move`,
      "POST",
      {
        scenarioId,
        groupId,
      },
    );
    assert.equal(moved.status, 200);
    assert.deepEqual((moved.json.scenario as { suites: string[] }).suites, [
      "Папка",
    ]);

    // По groupName (свободная группа).
    const byName = await req(
      `${api.url}/api/v1/qa/catalog-groups/move`,
      "POST",
      { scenarioId, groupName: "Свободная" },
    );
    assert.deepEqual((byName.json.scenario as { suites: string[] }).suites, [
      "Свободная",
    ]);

    // null → возврат в дефолтную папку custom.
    const back = await req(`${api.url}/api/v1/qa/catalog-groups/move`, "POST", {
      scenarioId,
      groupId: null,
    });
    assert.deepEqual((back.json.scenario as { suites: string[] }).suites, [
      "custom",
    ]);
  } finally {
    await api.close();
  }
});

test("catalog-groups/move: не-custom сценарий → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/catalog-groups/move`, "POST", {
      scenarioId: "web.chat-send",
      groupName: "X",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("catalog-groups/copy: создаёт копию с новым id", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Оригинал",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const scenarioId = (created.json.scenario as { id: string }).id;

    const copy = await req(`${api.url}/api/v1/qa/catalog-groups/copy`, "POST", {
      scenarioId,
    });
    assert.equal(copy.status, 201);
    const copyDoc = copy.json.scenario as { id: string; title: string };
    assert.notEqual(copyDoc.id, scenarioId);
    assert.match(copyDoc.title, /копия/);
    assert.equal(customScenarios.docs.length, 2);
  } finally {
    await api.close();
  }
});

test("catalog-groups/copy-builtin: со steps → 201, без steps → 400", async () => {
  const { store } = makeStore();
  const dir = await mkdtemp(join(tmpdir(), "qa-catalog-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(
    catalogPath,
    JSON.stringify({
      scenarios: [
        {
          id: "builtin.with-steps",
          title: "С шагами",
          steps: [{ type: "open_page", path: "/chat" }],
        },
        { id: "builtin.no-steps", title: "Без шагов", checks: [] },
      ],
    }),
    "utf8",
  );
  const api = await startApi(store, catalogPath);
  try {
    const ok = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.with-steps" },
    );
    assert.equal(ok.status, 201);
    assert.match((ok.json.scenario as { id: string }).id, /^custom\./);

    const bad = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.no-steps" },
    );
    assert.equal(bad.status, 400);

    const missing = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.nope" },
    );
    assert.equal(missing.status, 404);
  } finally {
    await api.close();
  }
});

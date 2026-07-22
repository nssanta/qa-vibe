/** Юнит-тесты именованных наборов сценариев («Мои наборы»): CRUD + валидация. */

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

async function setup(): Promise<{
  store: Store;
  scenarioGroups: FakeCollection;
  catalogPath: string;
  url: string;
  close: () => Promise<void>;
}> {
  const scenarioGroups = new FakeCollection();
  const store = {
    scenarioGroups,
    overrides: new FakeCollection(),
    customScenarios: new FakeCollection(),
  } as unknown as Store;

  const dir = await mkdtemp(join(tmpdir(), "qa-scenario-groups-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(
    catalogPath,
    JSON.stringify({
      scenarios: [{ id: "web.chat-send" }, { id: "web.chat-guest.smoke" }],
    }),
    "utf8",
  );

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
    store,
    scenarioGroups,
    catalogPath,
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

test("groups: создание валидного набора (id из каталога и custom.*)", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "smoke-release",
      title: "Смоук перед релизом",
      scenarioIds: ["web.chat-send", "custom.my-test"],
    });
    assert.equal(res.status, 201);
    const group = res.json.group as {
      name: string;
      title: string;
      scenarioIds: string[];
    };
    assert.equal(group.name, "smoke-release");
    assert.equal(group.title, "Смоук перед релизом");
    assert.deepEqual(group.scenarioIds, ["web.chat-send", "custom.my-test"]);
  } finally {
    await ctx.close();
  }
});

test("groups: невалидный slug → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "Мой Набор",
      title: "Заголовок",
      scenarioIds: ["web.chat-send"],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: пустой scenarioIds → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "empty-set",
      title: "Пустой",
      scenarioIds: [],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: id не из каталога и не custom.* → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "bad-id",
      title: "Плохой id",
      scenarioIds: ["unknown.scenario"],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: дубль name → 409", async () => {
  const ctx = await setup();
  try {
    const body = { name: "dup", title: "T", scenarioIds: ["web.chat-send"] };
    const first = await req(`${ctx.url}/api/v1/qa/groups`, "POST", body);
    assert.equal(first.status, 201);
    const second = await req(`${ctx.url}/api/v1/qa/groups`, "POST", body);
    assert.equal(second.status, 409);
  } finally {
    await ctx.close();
  }
});

test("groups: GET отдаёт список, PUT обновляет title/scenarioIds, DELETE удаляет", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "my-set",
      title: "Мой набор",
      scenarioIds: ["web.chat-send"],
    });

    const list = await req(`${ctx.url}/api/v1/qa/groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    const upd = await req(`${ctx.url}/api/v1/qa/groups/my-set`, "PUT", {
      title: "Переименовано",
      scenarioIds: ["web.chat-send", "web.chat-guest.smoke"],
    });
    assert.equal(upd.status, 200);
    const updGroup = upd.json.group as { title: string; scenarioIds: string[] };
    assert.equal(updGroup.title, "Переименовано");
    assert.deepEqual(updGroup.scenarioIds, [
      "web.chat-send",
      "web.chat-guest.smoke",
    ]);

    const del = await req(`${ctx.url}/api/v1/qa/groups/my-set`, "DELETE");
    assert.equal(del.status, 200);
    assert.equal(ctx.scenarioGroups.docs.length, 0);
  } finally {
    await ctx.close();
  }
});

test("groups: PUT/DELETE несуществующего набора → 404", async () => {
  const ctx = await setup();
  try {
    const upd = await req(`${ctx.url}/api/v1/qa/groups/nope`, "PUT", {
      title: "X",
      scenarioIds: ["web.chat-send"],
    });
    assert.equal(upd.status, 404);
    const del = await req(`${ctx.url}/api/v1/qa/groups/nope`, "DELETE");
    assert.equal(del.status, 404);
  } finally {
    await ctx.close();
  }
});

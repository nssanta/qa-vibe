/** Юнит-тесты доставщика вебхуков (WebhookSender) и CRUD /webhooks. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import { WebhookSender } from "../webhooks/sender.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { RunDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** Мини-прогон для доставки. */
function run(seq: number): RunDoc {
  return {
    seq,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "schedule" },
    status: "passed",
    createdAt: new Date(),
    stats: { passed: 3, failed: 0, skipped: 0, flaky: 0 },
  };
}

test("WebhookSender: доставляет только включённым подписчикам события run.finished", async () => {
  const webhooks = new FakeCollection();
  await webhooks.insertOne({
    url: "https://ok",
    events: ["run.finished"],
    enabled: true,
    createdAt: new Date(),
  });
  await webhooks.insertOne({
    url: "https://disabled",
    events: ["run.finished"],
    enabled: false,
    createdAt: new Date(),
  });
  await webhooks.insertOne({
    url: "https://other-event",
    events: ["run.started"],
    enabled: true,
    createdAt: new Date(),
  });
  const store = {
    webhooks,
    schedules: new FakeCollection(),
  } as unknown as Store;

  const hits: string[] = [];
  const sender = new WebhookSender(store, {
    fetchImpl: async (url) => {
      hits.push(url);
      return { ok: true, status: 200 };
    },
  });
  await sender.deliverForRun(run(5));
  assert.deepEqual(hits, ["https://ok"]);
});

test("WebhookSender: HMAC-подпись при заданном secret", async () => {
  const webhooks = new FakeCollection();
  await webhooks.insertOne({
    url: "https://ok",
    events: ["run.finished"],
    secret: "s3cr3t",
    enabled: true,
    createdAt: new Date(),
  });
  const store = {
    webhooks,
    schedules: new FakeCollection(),
  } as unknown as Store;

  let sig: string | undefined;
  const sender = new WebhookSender(store, {
    fetchImpl: async (_url, init) => {
      sig = init.headers["x-qa-signature"];
      return { ok: true, status: 200 };
    },
  });
  await sender.deliverForRun(run(5));
  assert.ok(sig && sig.startsWith("sha256="));
});

test("WebhookSender: per-schedule webhookUrl при совпадении lastRunSeq", async () => {
  const schedules = new FakeCollection();
  await schedules.insertOne({
    name: "S",
    cron: "0 6 * * *",
    env: "dev",
    suite: "daily",
    enabled: true,
    webhookUrl: "https://schedule-hook",
    lastRunSeq: 5,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const store = {
    webhooks: new FakeCollection(),
    schedules,
  } as unknown as Store;

  const hits: string[] = [];
  const sender = new WebhookSender(store, {
    fetchImpl: async (url) => {
      hits.push(url);
      return { ok: true, status: 200 };
    },
  });
  await sender.deliverForRun(run(5));
  assert.deepEqual(hits, ["https://schedule-hook"]);
});

test("WebhookSender: ретрай после неуспеха, затем успех", async () => {
  const webhooks = new FakeCollection();
  await webhooks.insertOne({
    url: "https://flaky",
    events: ["run.finished"],
    enabled: true,
    createdAt: new Date(),
  });
  const store = {
    webhooks,
    schedules: new FakeCollection(),
  } as unknown as Store;

  let attempts = 0;
  const sender = new WebhookSender(store, {
    retries: 3,
    timeoutMs: 50,
    fetchImpl: async () => {
      attempts++;
      if (attempts < 2) throw new Error("network");
      return { ok: true, status: 200 };
    },
  });
  await sender.deliverForRun(run(5));
  assert.equal(attempts, 2);
});

// ── CRUD API ──────────────────────────────────────────────────────────────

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

test("POST /webhooks: валидный url → 201, невалидный → 400", async () => {
  const store = { webhooks: new FakeCollection() } as unknown as Store;
  const api = await startApi(store);
  try {
    const ok = await req(`${api.url}/api/v1/qa/webhooks`, "POST", {
      url: "https://example.com/hook",
    });
    assert.equal(ok.status, 201);
    assert.deepEqual((ok.json.webhook as { events: string[] }).events, [
      "run.finished",
    ]);

    const bad = await req(`${api.url}/api/v1/qa/webhooks`, "POST", {
      url: "ftp://nope",
    });
    assert.equal(bad.status, 400);
  } finally {
    await api.close();
  }
});

test("PUT/DELETE /webhooks/:id", async () => {
  const webhooks = new FakeCollection();
  const store = { webhooks } as unknown as Store;
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/webhooks`, "POST", {
      url: "https://a",
    });
    const id = (created.json.webhook as { _id: string })._id;

    const upd = await req(`${api.url}/api/v1/qa/webhooks/${id}`, "PUT", {
      url: "https://b",
      enabled: false,
    });
    assert.equal(upd.status, 200);
    assert.equal((upd.json.webhook as { url: string }).url, "https://b");

    const del = await req(`${api.url}/api/v1/qa/webhooks/${id}`, "DELETE");
    assert.equal(del.status, 200);
    assert.equal(webhooks.docs.length, 0);
  } finally {
    await api.close();
  }
});

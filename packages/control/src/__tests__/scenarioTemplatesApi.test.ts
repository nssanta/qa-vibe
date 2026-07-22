/** Юнит-тесты галереи заготовок сценариев (GET/POST /scenario-templates*). */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { SCENARIO_TEMPLATES } from "@qa/catalog";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

function makeStore(): { store: Store; customScenarios: FakeCollection } {
  const customScenarios = new FakeCollection();
  const store = {
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
  } as unknown as Store;
  return { store, customScenarios };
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

test("GET /scenario-templates: отдаёт SCENARIO_TEMPLATES как есть", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await req(
      `${api.url}/api/v1/qa/scenario-templates`,
      "GET",
    );
    assert.equal(status, 200);
    const templates = json.templates as { id: string }[];
    assert.equal(templates.length, SCENARIO_TEMPLATES.length);
    assert.equal(templates[0]?.id, SCENARIO_TEMPLATES[0]?.id);
  } finally {
    await api.close();
  }
});

test("POST /scenario-templates/take: создаёт custom-сценарий из заготовки", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  const tmpl = SCENARIO_TEMPLATES[0]!;
  try {
    const { status, json } = await req(
      `${api.url}/api/v1/qa/scenario-templates/take`,
      "POST",
      { id: tmpl.id },
    );
    assert.equal(status, 201);
    const scenario = json.scenario as {
      id: string;
      title: string;
      description?: string;
      steps: unknown[];
      suites: string[];
      envPolicy: Record<string, string>;
      version: number;
      archived: boolean;
    };
    assert.match(scenario.id, /^custom\./);
    assert.equal(scenario.title, tmpl.title);
    assert.equal(scenario.description, tmpl.description);
    assert.deepEqual(scenario.steps, tmpl.steps);
    assert.deepEqual(scenario.suites, ["custom"]);
    assert.deepEqual(scenario.envPolicy, { dev: "full", prod: "full" });
    assert.equal(scenario.version, 1);
    assert.equal(scenario.archived, false);
    assert.equal(customScenarios.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("POST /scenario-templates/take: неизвестный id → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status } = await req(
      `${api.url}/api/v1/qa/scenario-templates/take`,
      "POST",
      { id: "tmpl.nonexistent" },
    );
    assert.equal(status, 404);
  } finally {
    await api.close();
  }
});

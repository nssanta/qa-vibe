/** Юнит-тесты CRUD кастомных сценариев и ai/draft (с fake LLM). */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** Store поверх FakeCollection (customScenarios + прочие пустые). */
function makeStore(): { store: Store; customScenarios: FakeCollection } {
  const customScenarios = new FakeCollection();
  const store = {
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
    aiDiagnoses: new FakeCollection(),
  } as unknown as Store;
  return { store, customScenarios };
}

/** Fake LLM-клиент: возвращает заранее заданные ответы по очереди. */
function fakeLlm(replies: string[]): LlmClient & { calls: LlmCompleteOpts[] } {
  const calls: LlmCompleteOpts[] = [];
  let i = 0;
  return {
    calls,
    async complete(opts: LlmCompleteOpts): Promise<string> {
      calls.push(opts);
      return replies[Math.min(i++, replies.length - 1)] ?? "";
    },
    modelName(): string {
      return "fake-model";
    },
  };
}

async function startApi(
  store: Store,
  llm?: LlmClient,
): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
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
      ...(llm ? { llm } : {}),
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

async function postJson(
  url: string,
  body: unknown,
  method = "POST",
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

test("POST /custom-scenarios: создаёт сценарий с id custom.* и version 1", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios`,
      {
        title: "Открыть чат",
        steps: [
          { type: "open_page", path: "/chat" },
          { type: "element_visible", name: "композер", selector: "textarea" },
        ],
      },
    );
    assert.equal(status, 201);
    const scenario = json.scenario as {
      id: string;
      version: number;
      archived: boolean;
    };
    assert.match(scenario.id, /^custom\./);
    assert.equal(scenario.version, 1);
    assert.equal(scenario.archived, false);
    assert.equal(customScenarios.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("POST /custom-scenarios: невалидные шаги → 400 с issues", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios`,
      { title: "Плохой", steps: [{ type: "eval", code: "x" }] },
    );
    assert.equal(status, 400);
    assert.ok(Array.isArray(json.issues));
  } finally {
    await api.close();
  }
});

test("PUT /custom-scenarios/:id: обновляет и бампит version", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "V1",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;
    const upd = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      { title: "V2", steps: [{ type: "wait", seconds: 1 }] },
      "PUT",
    );
    assert.equal(upd.status, 200);
    const scenario = upd.json.scenario as { title: string; version: number };
    assert.equal(scenario.title, "V2");
    assert.equal(scenario.version, 2);
  } finally {
    await api.close();
  }
});

test("DELETE /custom-scenarios/:id: архивирует (не удаляет физически)", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const created = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "Архив",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;
    const del = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      {},
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(customScenarios.docs.length, 1);
    assert.equal(customScenarios.docs[0]?.archived, true);
  } finally {
    await api.close();
  }
});

test("GET /custom-scenarios: по умолчанию скрывает архивные", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const c = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "Скрыть",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (c.json.scenario as { id: string }).id;
    await postJson(`${api.url}/api/v1/qa/custom-scenarios/${id}`, {}, "DELETE");
    const res = await fetch(`${api.url}/api/v1/qa/custom-scenarios`);
    const json = (await res.json()) as { scenarios: unknown[] };
    assert.equal(json.scenarios.length, 0);
  } finally {
    await api.close();
  }
});

// ── ai/draft ─────────────────────────────────────────────────────────────────

test("POST /ai/draft: fake LLM → валидные шаги", async () => {
  const { store } = makeStore();
  const llm = fakeLlm([
    JSON.stringify([
      { type: "open_page", path: "/chat" },
      { type: "chat_ask", message: "2+2?" },
      { type: "chat_expect_reply", minLength: 1 },
    ]),
  ]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "открыть чат и спросить 2+2",
    });
    assert.equal(status, 200);
    const steps = json.steps as { type: string }[];
    assert.equal(steps.length, 3);
    assert.equal(steps[0]?.type, "open_page");
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: не-тестовое описание → 422 без ретрая", async () => {
  const { store } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({ not_a_test: "это приветствие, а не сценарий" }),
  ]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "Привет.",
    });
    assert.equal(status, 422);
    assert.match(String(json.error), /не похоже на сценарий теста/);
    assert.equal(llm.calls.length, 1); // отказ распознан сразу, без ретрая
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: невалидный JSON — ретрай, затем 422", async () => {
  const { store } = makeStore();
  const llm = fakeLlm(["не json", "тоже не json"]);
  const api = await startApi(store, llm);
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "мусор",
    });
    assert.equal(status, 422);
    assert.equal(llm.calls.length, 2); // был ровно один ретрай
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: без LLM → 503", async () => {
  const { store } = makeStore();
  const api = await startApi(store); // llm не передан
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "что-нибудь",
    });
    assert.equal(status, 503);
  } finally {
    await api.close();
  }
});

/**
 * Юнит-тесты HTTP-контракта ИИ-агента сборки сценариев: `POST /ai/agent`
 * (старт сессии, 201/400/503), `GET /ai/agent/:sessionId` (статус/финал),
 * `GET /ai/agent/:sessionId/events` (постраничный живой лог).
 */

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
import type { WebFetchClient } from "../llm/webFetch.js";
import type { RunDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

const VALID_STEPS = [{ type: "open_page", path: "/chat" }];

/** Fake LLM: dry-run валидных шагов, затем done (контракт браузерного агента). */
function fakeLlmDoneImmediately(): LlmClient & { calls: LlmCompleteOpts[] } {
  const calls: LlmCompleteOpts[] = [];
  let call = 0;
  return {
    calls,
    async complete(opts: LlmCompleteOpts): Promise<string> {
      calls.push(opts);
      call += 1;
      return JSON.stringify(call === 1
        ? { tool: "dry_run", args: { steps: VALID_STEPS } }
        : { done: { steps: VALID_STEPS, summary: "готово" } });
    },
    modelName: () => "fake-model",
  };
}

/** Fake LLM: один промежуточный tool-ход (inspect) перед done — для теста пагинации событий. */
function fakeLlmMultiStep(): LlmClient {
  const replies = [
    JSON.stringify({ thought: "смотрю каталог шагов", tool: "inspect", args: { kind: "steps" } }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({ done: { steps: VALID_STEPS, summary: "готово" } }),
  ];
  let i = 0;
  return {
    async complete(): Promise<string> {
      return replies[i++]!;
    },
    modelName: () => "fake-model",
  };
}

function fakeWebFetch(): WebFetchClient {
  return { isConfigured: () => false, fetchPage: async () => ({ error: "n/a" }) };
}

function makeFakeRunner(runs: FakeCollection): {
  enqueue(input: { env: string; scenarios: string[]; trigger: { type: "api"; actor?: string } }): Promise<RunDoc>;
} {
  let seq = 0;
  return {
    async enqueue(input): Promise<RunDoc> {
      seq += 1;
      const doc: RunDoc = {
        seq,
        suite: "",
        env: input.env,
        scenarios: input.scenarios,
        platforms: "",
        trigger: input.trigger,
        status: "passed",
        createdAt: new Date(),
        perTest: [],
      };
      await runs.insertOne(doc as unknown as Record<string, unknown>);
      return doc;
    },
  };
}

/** Store поверх FakeCollection со всем, что нужно ai/agent + dry_run. */
function makeStore(): {
  store: Store;
  aiAgentSessions: FakeCollection;
  aiAgentEvents: FakeCollection;
  customScenarios: FakeCollection;
  runs: FakeCollection;
} {
  const aiAgentSessions = new FakeCollection();
  const aiAgentEvents = new FakeCollection();
  const customScenarios = new FakeCollection();
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  const store = {
    aiAgentSessions,
    aiAgentEvents,
    customScenarios,
    runs,
    runEvents,
    overrides: new FakeCollection(),
    aiDiagnoses: new FakeCollection(),
  } as unknown as Store;
  return { store, aiAgentSessions, aiAgentEvents, customScenarios, runs };
}

async function startApi(
  store: Store,
  opts: { llm?: LlmClient; runner?: unknown } = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: (opts.runner ?? {}) as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live: new LiveHub(),
      webFetch: fakeWebFetch(),
      ...(opts.llm ? { llm: opts.llm } : {}),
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
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

/** Поллит GET /ai/agent/:id, пока status не выйдет из "running" (или до предела попыток). */
async function waitFinished(
  baseUrl: string,
  sessionId: string,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`${baseUrl}/api/v1/qa/ai/agent/${sessionId}`);
    const json = (await res.json()) as { session?: Record<string, unknown> };
    if (json.session && json.session.status !== "running") return json.session;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("сессия не завершилась вовремя");
}

// ── POST /ai/agent ───────────────────────────────────────────────────────────

test("POST /ai/agent: без LLM → 503", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "проверь чат",
    });
    assert.equal(status, 503);
  } finally {
    await api.close();
  }
});

test("POST /ai/agent: ни description, ни url → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store, { llm: fakeLlmDoneImmediately() });
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/agent`, {});
    assert.equal(status, 400);
    assert.match(String(json.error), /description|url/);
  } finally {
    await api.close();
  }
});

test("POST /ai/agent: валидный запрос → 201 {sessionId}, сессия появляется и завершается done", async () => {
  const { store, aiAgentSessions, runs } = makeStore();
  const llm = fakeLlmDoneImmediately();
  const runner = makeFakeRunner(runs);
  const api = await startApi(store, { llm, runner });
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "проверить чат: открыть и посмотреть",
    });
    assert.equal(status, 201);
    const sessionId = String(json.sessionId);
    assert.ok(sessionId.length > 0);

    const finalSession = await waitFinished(api.url, sessionId);
    assert.equal(finalSession.status, "done");
    assert.equal(finalSession.stopReason, "done");
    assert.deepEqual(finalSession.steps, VALID_STEPS);
    assert.equal(finalSession.summary, "готово");
    assert.equal(aiAgentSessions.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("GET /ai/agent/:id: неизвестная сессия → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store, { llm: fakeLlmDoneImmediately() });
  try {
    const res = await fetch(`${api.url}/api/v1/qa/ai/agent/does-not-exist`);
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

// ── GET /ai/agent/:id/events ─────────────────────────────────────────────────

test("GET /ai/agent/:id/events: постраничная выдача (after/limit) в хронологическом порядке", async () => {
  const { store, runs } = makeStore();
  const llm = fakeLlmMultiStep();
  const runner = makeFakeRunner(runs);
  const api = await startApi(store, { llm, runner });
  try {
    const { json } = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "что-нибудь",
    });
    const sessionId = String(json.sessionId);
    await waitFinished(api.url, sessionId);

    const res = await fetch(`${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=1`);
    const body = (await res.json()) as {
      events: Array<{ seq: number; type: string }>;
      nextAfter: number;
      hasMore: boolean;
    };
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0]?.seq, 1);
    assert.equal(body.hasMore, true);

    const res2 = await fetch(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/events?after=${body.nextAfter}&limit=100`,
    );
    const body2 = (await res2.json()) as { events: Array<{ seq: number }> };
    assert.ok(body2.events.length >= 1);
    assert.ok(body2.events.every((e) => e.seq > body.nextAfter));
    // done — последнее событие сессии.
    const lastType = (
      (await (
        await fetch(`${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=100`)
      ).json()) as { events: Array<{ type: string }> }
    ).events.at(-1)?.type;
    assert.equal(lastType, "done");
  } finally {
    await api.close();
  }
});

test("GET /ai/agent/:id/events: невалидный after → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store, { llm: fakeLlmDoneImmediately() });
  try {
    const res = await fetch(`${api.url}/api/v1/qa/ai/agent/x/events?after=не-число`);
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

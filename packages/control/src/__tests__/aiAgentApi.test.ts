/**
 * Юнит-тесты HTTP-контракта ИИ-агента сборки сценариев: `POST /ai/agent`
 * (старт сессии, 201/400/503), `GET /ai/agent/:sessionId` (статус/финал),
 * `GET /ai/agent/:sessionId/events` (постраничный живой лог).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import { aiAgentRouter } from "../http/routes/aiAgent.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import type { WebFetchClient } from "../llm/webFetch.js";
import type { RunDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";
import type {
  AgentBrowserEvidence,
  AgentBrowserSession,
  AgentBrowserSessionRegistryLike,
} from "../llm/agentBrowserSession.js";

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
      return JSON.stringify(
        call === 1
          ? { tool: "dry_run", args: { steps: VALID_STEPS } }
          : { done: { steps: VALID_STEPS, summary: "готово" } },
      );
    },
    modelName: () => "fake-model",
  };
}

/** Fake LLM: один промежуточный tool-ход (inspect) перед done — для теста пагинации событий. */
function fakeLlmMultiStep(): LlmClient {
  const replies = [
    JSON.stringify({
      thought: "смотрю каталог шагов",
      tool: "inspect",
      args: { kind: "steps" },
    }),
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
  return {
    isConfigured: () => false,
    fetchPage: async () => ({ error: "n/a" }),
  };
}

function makeFakeRunner(runs: FakeCollection): {
  enqueue(input: {
    env: string;
    scenarios: string[];
    trigger: { type: "api"; actor?: string };
  }): Promise<RunDoc>;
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

async function startDirectAgentApi(input: {
  store: Store;
  llm: LlmClient;
  runner: unknown;
  browserSessions: AgentBrowserSessionRegistryLike;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1/qa",
    aiAgentRouter({
      store: input.store,
      catalogPath: "/nonexistent/catalog.json",
      runner: input.runner as never,
      webFetch: fakeWebFetch(),
      llm: input.llm,
      browserSessions: input.browserSessions,
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((resolve) =>
    server.once("listening", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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

async function waitAgentStatus(
  baseUrl: string,
  sessionId: string,
  expected: string,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < 200; i++) {
    const res = await fetch(`${baseUrl}/api/v1/qa/ai/agent/${sessionId}`);
    const json = (await res.json()) as {
      session?: Record<string, unknown>;
    };
    if (json.session?.status === expected) return json.session;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`сессия не достигла status=${expected}`);
}

async function waitFor(
  predicate: () => boolean,
  detail: string,
): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(detail);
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
    const { status, json } = await postJson(
      `${api.url}/api/v1/qa/ai/agent`,
      {},
    );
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

test("Browser Agent v2 API: exact target, approval_required → /respond → done с evidence/replay", async () => {
  const { store, runs } = makeStore();
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "generic fixture",
    isDefault: true,
    createdAt: new Date(),
    activeTargetId: "target-safe",
    targets: [
      {
        id: "target-safe",
        name: "QA",
        env: "qa",
        riskClass: "safe",
        webUrl: "https://target.example",
      },
    ],
    packRefs: [{ id: "generic-web", version: "1" }],
  });
  settings.docs.push({
    _id: "active",
    projectId: String(projectId),
  } as never);
  Object.assign(store as unknown as Record<string, unknown>, {
    projects,
    settings,
  });

  const evidence: AgentBrowserEvidence = {
    id: "ev-api",
    ts: new Date(0).toISOString(),
    action: "click",
    url: "https://target.example/",
    title: "Target",
    text: "clicked",
    elements: [],
    consoleErrors: [],
    networkFailures: [],
    screenshotId: "shot-api",
    screenshotSha256: "sha-api",
  };
  const browserSession: AgentBrowserSession = {
    async execute(_action, _args, opts) {
      if (!opts?.approvalId) {
        return {
          status: "approval_required",
          request: {
            requestId: "approval-api",
            action: "click",
            risk: "destructive",
            summary: "Delete fixture",
            args: { selector: "#delete" },
          },
        };
      }
      return { status: "ok", evidence };
    },
    evidence: () => [evidence],
    close: async () => {},
  };
  const browserSessions: AgentBrowserSessionRegistryLike = {
    open: async (input) => {
      assert.equal(input.target.id, "target-safe");
      return browserSession;
    },
    get: () => browserSession,
    close: async () => {},
    getScreenshot: () => undefined,
  };
  const replies = [
    JSON.stringify({
      tool: "click",
      args: { selector: "#delete" },
    }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({
      done: { steps: VALID_STEPS, summary: "v2 done" },
    }),
  ];
  let replyIndex = 0;
  const llm: LlmClient = {
    complete: async () => replies[replyIndex++]!,
    modelName: () => "fake-v2",
  };
  const api = await startDirectAgentApi({
    store,
    llm,
    runner: makeFakeRunner(runs),
    browserSessions,
  });
  try {
    const wrongTarget = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "test",
      env: "qa",
      targetId: "other-target",
      safetyMode: "safe",
    });
    assert.equal(wrongTarget.status, 400);

    const started = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "test approval",
      env: "qa",
      targetId: "target-safe",
      safetyMode: "safe",
    });
    assert.equal(started.status, 201);
    const sessionId = String(started.json.sessionId);
    const paused = await waitAgentStatus(
      api.url,
      sessionId,
      "approval_required",
    );
    assert.equal(
      (paused.pendingRequest as Record<string, unknown>).requestId,
      "approval-api",
    );

    const resumed = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/respond`,
      { requestId: "approval-api", approved: true },
    );
    assert.equal(resumed.status, 200);
    const done = await waitAgentStatus(api.url, sessionId, "done");
    assert.deepEqual(done.steps, VALID_STEPS);
    assert.equal(done.summary, "v2 done");
    assert.deepEqual(done.evidence, [
      {
        id: "ev-api",
        ts: new Date(0).toISOString(),
        action: "click",
        url: "https://target.example/",
        title: "Target",
        screenshotId: "shot-api",
        screenshotSha256: "sha-api",
      },
    ]);

    const events = (await (
      await fetch(`${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=100`)
    ).json()) as { events: Array<{ type: string }> };
    for (const type of [
      "approval_required",
      "resumed",
      "evidence",
      "replay_started",
      "replay_result",
      "done",
    ]) {
      assert.ok(
        events.events.some((event) => event.type === type),
        type,
      );
    }
  } finally {
    await api.close();
  }
});

test("AI agent lifecycle: pause aborts LLM safely, resume continues the same session", async () => {
  const { store, runs } = makeStore();
  let calls = 0;
  const llm: LlmClient = {
    async complete(opts) {
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((_resolve, reject) => {
          opts.abortSignal?.addEventListener(
            "abort",
            () => reject(new Error("cancelled")),
            { once: true },
          );
        });
      }
      return calls === 2
        ? JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } })
        : JSON.stringify({
            done: { steps: VALID_STEPS, summary: "после паузы" },
          });
    },
    modelName: () => "controlled-fake",
  };
  const browserSessions: AgentBrowserSessionRegistryLike = {
    open: async () => {
      throw new Error("browser must not open without a project target");
    },
    get: () => undefined,
    getScreenshot: () => undefined,
    close: async () => {},
  };
  const api = await startDirectAgentApi({
    store,
    llm,
    runner: makeFakeRunner(runs),
    browserSessions,
  });
  try {
    const started = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "проверить жизненный цикл",
    });
    assert.equal(started.status, 201);
    const sessionId = String(started.json.sessionId);
    await waitFor(() => calls === 1, "LLM call did not start");

    const paused = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/pause`,
      {},
    );
    assert.deepEqual(paused, {
      status: 200,
      json: { ok: true, status: "paused" },
    });
    assert.equal(
      (await waitAgentStatus(api.url, sessionId, "paused")).status,
      "paused",
    );

    const resumed = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/resume`,
      {},
    );
    assert.deepEqual(resumed, {
      status: 200,
      json: { ok: true, status: "running" },
    });
    const done = await waitAgentStatus(api.url, sessionId, "done");
    assert.equal(done.summary, "после паузы");
    const events = (await (
      await fetch(`${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=100`)
    ).json()) as {
      events: Array<{ type: string; payload: Record<string, unknown> }>;
    };
    assert.ok(
      events.events.some(
        (event) =>
          event.type === "session_lifecycle" &&
          event.payload.action === "paused",
      ),
    );
    assert.ok(
      events.events.some(
        (event) =>
          event.type === "session_lifecycle" &&
          event.payload.action === "resumed",
      ),
    );
  } finally {
    await api.close();
  }
});

test("AI agent lifecycle: takeover enables scoped manual input and stop closes it", async () => {
  const { store, runs } = makeStore();
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "universal fixture",
    isDefault: true,
    createdAt: new Date(),
    targets: [
      {
        id: "target",
        name: "QA",
        env: "qa",
        riskClass: "safe",
        webUrl: "https://target.example",
      },
    ],
    packRefs: [{ id: "generic-web", version: "1" }],
  });
  settings.docs.push({ _id: "active", projectId: String(projectId) } as never);
  Object.assign(store as unknown as Record<string, unknown>, {
    projects,
    settings,
  });
  let calls = 0;
  const llm: LlmClient = {
    async complete(opts) {
      calls += 1;
      return new Promise<string>((_resolve, reject) => {
        opts.abortSignal?.addEventListener(
          "abort",
          () => reject(new Error("cancelled")),
          { once: true },
        );
      });
    },
    modelName: () => "controlled-fake",
  };
  const manualEvidence: AgentBrowserEvidence = {
    id: "manual-evidence",
    ts: new Date(0).toISOString(),
    action: "manual_input",
    url: "https://target.example/",
    title: "Target",
    text: "manual click",
    elements: [],
    consoleErrors: [],
    networkFailures: [],
    screenshotId: "manual-shot",
  };
  const browser: AgentBrowserSession = {
    execute: async () => ({ status: "ok", evidence: manualEvidence }),
    evidence: () => [],
    manualInput: async (cmd) => {
      assert.equal(cmd.type, "mouse");
      return manualEvidence;
    },
    close: async () => {},
  };
  const browserSessions: AgentBrowserSessionRegistryLike = {
    open: async () => browser,
    get: () => browser,
    getScreenshot: (_sessionId, screenshotId) =>
      screenshotId === "manual-shot"
        ? { body: Buffer.from("jpeg"), contentType: "image/jpeg" }
        : undefined,
    close: async () => {},
  };
  const api = await startDirectAgentApi({
    store,
    llm,
    runner: makeFakeRunner(runs),
    browserSessions,
  });
  try {
    const started = await postJson(`${api.url}/api/v1/qa/ai/agent`, {
      description: "остановить агента и проверить браузер",
      env: "qa",
      targetId: "target",
    });
    const sessionId = String(started.json.sessionId);
    await waitFor(() => calls === 1, "LLM call did not start");
    const takeover = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/takeover`,
      {},
    );
    assert.deepEqual(takeover, {
      status: 200,
      json: { ok: true, status: "manual" },
    });
    await waitAgentStatus(api.url, sessionId, "manual");

    const input = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/input`,
      {
        type: "mouse",
        action: "click",
        x: 0.5,
        y: 0.5,
      },
    );
    assert.equal(input.status, 200);
    assert.equal(
      (input.json.evidence as Record<string, unknown>).screenshotId,
      "manual-shot",
    );

    const liveAbort = new AbortController();
    const live = await fetch(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/live`,
      {
        signal: liveAbort.signal,
      },
    );
    const firstChunk = await live.body!.getReader().read();
    liveAbort.abort();
    assert.match(new TextDecoder().decode(firstChunk.value), /event: frame/);
    assert.match(new TextDecoder().decode(firstChunk.value), /anBlZw==/);

    const stop = await postJson(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/stop`,
      {},
    );
    assert.deepEqual(stop, {
      status: 200,
      json: { ok: true, status: "stopped" },
    });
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

    const res = await fetch(
      `${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=1`,
    );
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
        await fetch(
          `${api.url}/api/v1/qa/ai/agent/${sessionId}/events?limit=100`,
        )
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
    const res = await fetch(
      `${api.url}/api/v1/qa/ai/agent/x/events?after=не-число`,
    );
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

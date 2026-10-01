/**
 * Юнит-тесты полного журнала шагов прогона (qa_db.run_events):
 * parseRunEvent/parseRunEvents (в т.ч. `step-end` и приём массива),
 * applyRunEvents (batch insertMany), GET /runs/:seq/log (пагинация/onlyErrors)
 * и ретенция (Runner.applyRetention чистит run_events по seq).
 *
 * Плюс браузерная наблюдаемость (задача #19): parseRunEvent для
 * console/network/sse, applyRunEvents (чистый лог — без мутации run/perTest)
 * и GET /runs/:seq/events (фильтр по channel).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ObjectId } from "mongodb";
import {
  applyRunEvents,
  parseRunEvent,
  parseRunEvents,
} from "../runner/events.js";
import { apiRouter } from "../http/api.js";
import { Runner } from "../runner/runner.js";
import type { Store } from "../store/mongo.js";
import type { Runner as RunnerType } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { RunDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

// ── parseRunEvent: step-end ─────────────────────────────────────────────────

test("parseRunEvent: step-end валидное и невалидное тело", () => {
  assert.deepEqual(
    parseRunEvent({
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: "Click",
      category: "pw:api",
      durationMs: 120,
      depth: 0,
    }),
    {
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: "Click",
      category: "pw:api",
      durationMs: 120,
      depth: 0,
    },
  );
  // С ошибкой.
  assert.deepEqual(
    parseRunEvent({
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: "Отправка",
      category: "test.step",
      durationMs: 30,
      depth: 1,
      error: "boom",
    }),
    {
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: "Отправка",
      category: "test.step",
      durationMs: 30,
      depth: 1,
      error: "boom",
    },
  );
  // Невалидное: нет depth.
  assert.equal(
    parseRunEvent({
      type: "step-end",
      testTitle: "t",
      project: "p",
      title: "Click",
      category: "pw:api",
      durationMs: 1,
    }),
    null,
  );
});

// ── parseRunEvent: браузерная наблюдаемость (console/network/sse, задача #19) ──

test("parseRunEvent: console — валидное и невалидное тело", () => {
  assert.deepEqual(
    parseRunEvent({
      type: "console",
      ts: 1700000000000,
      payload: {
        level: "error",
        text: "TypeError: boom",
        location: "app.js:12",
        scenarioId: "web.chat",
      },
    }),
    {
      type: "console",
      ts: 1700000000000,
      payload: {
        level: "error",
        text: "TypeError: boom",
        location: "app.js:12",
        scenarioId: "web.chat",
      },
    },
  );
  // Без ts/location/scenarioId (минимально необходимые поля).
  assert.deepEqual(
    parseRunEvent({ type: "console", payload: { level: "log", text: "hi" } }),
    { type: "console", payload: { level: "log", text: "hi" } },
  );
  // Невалидный level.
  assert.equal(
    parseRunEvent({
      type: "console",
      payload: { level: "trace", text: "hi" },
    }),
    null,
  );
  // Нет text.
  assert.equal(
    parseRunEvent({ type: "console", payload: { level: "log" } }),
    null,
  );
  // payload не объект.
  assert.equal(parseRunEvent({ type: "console", payload: "boom" }), null);
});

test("parseRunEvent: network — F12-детали (#41) headers/body passthrough + фильтр не-строк", () => {
  // Заголовки/превью тел проходят как есть; не-строковые значения заголовков
  // отфильтровываются (сама маскировка секретов — на стороне e2e).
  assert.deepEqual(
    parseRunEvent({
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        reqHeaders: { "content-type": "application/json", "x-num": 5 },
        respHeaders: { "content-length": "42" },
        reqBodyPreview: '{"q":"hi"}',
        respBodyPreview: "ok",
      },
    }),
    {
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        reqHeaders: { "content-type": "application/json" },
        respHeaders: { "content-length": "42" },
        reqBodyPreview: '{"q":"hi"}',
        respBodyPreview: "ok",
      },
    },
  );
  // Пустая карта заголовков → поле опускается (не засоряем payload).
  assert.deepEqual(
    parseRunEvent({
      type: "network",
      payload: { method: "GET", url: "https://x", reqHeaders: {} },
    }),
    { type: "network", payload: { method: "GET", url: "https://x" } },
  );
});

test("parseRunEvent: network — валидное и невалидное тело", () => {
  assert.deepEqual(
    parseRunEvent({
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        status: 500,
        resourceType: "fetch",
        durationMs: 120,
        failed: false,
        scenarioId: "web.chat",
      },
    }),
    {
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        status: 500,
        resourceType: "fetch",
        durationMs: 120,
        failed: false,
        scenarioId: "web.chat",
      },
    },
  );
  // Сетевой сбой без status, но с errorText.
  assert.deepEqual(
    parseRunEvent({
      type: "network",
      payload: {
        method: "POST",
        url: "https://api.example.com/x",
        failed: true,
        errorText: "net::ERR_CONNECTION_REFUSED",
      },
    }),
    {
      type: "network",
      payload: {
        method: "POST",
        url: "https://api.example.com/x",
        failed: true,
        errorText: "net::ERR_CONNECTION_REFUSED",
      },
    },
  );
  // Нет url.
  assert.equal(
    parseRunEvent({ type: "network", payload: { method: "GET" } }),
    null,
  );
  // Нет method.
  assert.equal(
    parseRunEvent({
      type: "network",
      payload: { url: "https://x.test" },
    }),
    null,
  );
});

test("parseRunEvent: sse — валидное и невалидное тело", () => {
  assert.deepEqual(
    parseRunEvent({
      type: "sse",
      payload: {
        url: "https://api.example.com/stream",
        phase: "message",
        eventName: "delta",
        dataPreview: "Привет",
        bytes: 42,
      },
    }),
    {
      type: "sse",
      payload: {
        url: "https://api.example.com/stream",
        phase: "message",
        eventName: "delta",
        dataPreview: "Привет",
        bytes: 42,
      },
    },
  );
  // Невалидная phase.
  assert.equal(
    parseRunEvent({
      type: "sse",
      payload: { url: "https://x.test", phase: "boom" },
    }),
    null,
  );
  // Нет url.
  assert.equal(
    parseRunEvent({ type: "sse", payload: { phase: "open" } }),
    null,
  );
});

// ── parseRunEvents: одиночный объект и массив ───────────────────────────────

test("parseRunEvents: одиночный объект оборачивается в массив из одного", () => {
  const events = parseRunEvents({ type: "run-begin", total: 3 });
  assert.deepEqual(events, [{ type: "run-begin", total: 3 }]);
});

test("parseRunEvents: массив валидных событий", () => {
  const events = parseRunEvents([
    {
      type: "step-end",
      testTitle: "t",
      project: "p",
      title: "Click",
      category: "pw:api",
      durationMs: 1,
      depth: 0,
    },
    {
      type: "step-end",
      testTitle: "t",
      project: "p",
      title: "Fill",
      category: "pw:api",
      durationMs: 2,
      depth: 1,
    },
  ]);
  assert.equal(events?.length, 2);
});

test("parseRunEvents: пустой массив → пустой массив (не null)", () => {
  assert.deepEqual(parseRunEvents([]), []);
});

test("parseRunEvents: хотя бы один невалидный элемент → null", () => {
  assert.equal(
    parseRunEvents([
      { type: "run-begin", total: 1 },
      { type: "run-begin" }, // невалидно — нет total
    ]),
    null,
  );
});

test("parseRunEvents: не объект и не массив → null", () => {
  assert.equal(parseRunEvents("boom"), null);
  assert.equal(parseRunEvents(null), null);
});

// ── applyRunEvents: батч-применение + insertMany в run_events ───────────────

/** Стор поверх in-memory коллекций с одним running-прогоном (seq=1). */
function makeStoreWithRun(overrides: Partial<RunDoc> = {}): {
  store: Store;
  runs: FakeCollection;
  runEvents: FakeCollection;
} {
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  const doc: RunDoc = {
    seq: 1,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "running",
    createdAt: new Date(),
    progress: { current: null, done: 0, total: 0 },
    perTest: [],
    ...overrides,
  };
  runs.docs.push({ ...(doc as unknown as Record<string, unknown>) });
  const store = { runs, runEvents } as unknown as Store;
  return { store, runs, runEvents };
}

test("applyRunEvents: пачка step-end пишется одним insertMany в run_events", async () => {
  const { store, runEvents } = makeStoreWithRun();
  const events = parseRunEvents([
    {
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: 'Navigate to "/"',
      category: "pw:api",
      durationMs: 200,
      depth: 0,
    },
    {
      type: "step-end",
      testTitle: "Чат",
      project: "web-guest",
      title: "Отправка сообщения",
      category: "test.step",
      durationMs: 500,
      depth: 0,
    },
  ]);
  assert.ok(events);
  const result = await applyRunEvents(store, 1, events!);
  assert.equal(result, "ok");
  assert.equal(runEvents.docs.length, 2);
  assert.equal(runEvents.docs[0]?.seq, 1);
  assert.equal(runEvents.docs[0]?.type, "step-end");
  const payload0 = runEvents.docs[0]?.payload as Record<string, unknown>;
  assert.equal(payload0.title, 'Navigate to "/"');
  assert.ok(runEvents.docs[0]?.ts instanceof Date);
});

test("applyRunEvents: test-begin/test-end тоже попадают в run_events (полная хронология)", async () => {
  const { store, runEvents } = makeStoreWithRun();
  const events = parseRunEvents([
    { type: "test-begin", title: "Чат", project: "web-guest" },
    {
      type: "test-end",
      title: "Чат",
      project: "web-guest",
      status: "passed",
      durationMs: 42,
    },
  ]);
  assert.ok(events);
  await applyRunEvents(store, 1, events!);
  assert.deepEqual(
    runEvents.docs.map((d) => d.type),
    ["test-begin", "test-end"],
  );
});

test("applyRunEvents: событие `step` НЕ пишется в run_events (эфемерный указатель)", async () => {
  const { store, runEvents } = makeStoreWithRun();
  const events = parseRunEvents({
    type: "step",
    title: "Click",
    testTitle: "t",
  });
  assert.ok(events);
  await applyRunEvents(store, 1, events!);
  assert.equal(runEvents.docs.length, 0);
});

// ── applyRunEvents: браузерная наблюдаемость — чистый лог (задача #19) ─────

test("applyRunEvents: console/network/sse пишутся в run_events, НЕ трогая progress/perTest", async () => {
  const { store, runs, runEvents } = makeStoreWithRun();
  const events = parseRunEvents([
    {
      type: "console",
      payload: { level: "error", text: "TypeError: boom" },
    },
    {
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        status: 500,
        failed: false,
      },
    },
    {
      type: "sse",
      payload: { url: "https://api.example.com/stream", phase: "open" },
    },
  ]);
  assert.ok(events);
  const before = JSON.stringify(runs.docs[0]);
  const result = await applyRunEvents(store, 1, events!);
  assert.equal(result, "ok");

  // Прогресс/perTest прогона НЕ изменились — событие чисто логовое.
  assert.equal(JSON.stringify(runs.docs[0]), before);

  // Все три записаны в run_events как есть (type+payload+ts+seq).
  assert.deepEqual(
    runEvents.docs.map((d) => d.type),
    ["console", "network", "sse"],
  );
  assert.equal(runEvents.docs[0]?.seq, 1);
  assert.ok(runEvents.docs[0]?.ts instanceof Date);
  const consolePayload = runEvents.docs[0]?.payload as Record<string, unknown>;
  assert.equal(consolePayload.level, "error");
  assert.equal(consolePayload.text, "TypeError: boom");
  const networkPayload = runEvents.docs[1]?.payload as Record<string, unknown>;
  assert.equal(networkPayload.status, 500);
  const ssePayload = runEvents.docs[2]?.payload as Record<string, unknown>;
  assert.equal(ssePayload.phase, "open");
});

test("applyRunEvents: console с явным ts → запись использует ts события, а не время применения", async () => {
  const { store, runEvents } = makeStoreWithRun();
  const events = parseRunEvents({
    type: "console",
    ts: 1700000000000,
    payload: { level: "warn", text: "деprecated API" },
  });
  assert.ok(events);
  await applyRunEvents(store, 1, events!);
  const ts = runEvents.docs[0]?.ts as Date;
  assert.equal(ts.getTime(), 1700000000000);
});

test("applyRunEvents: браузерное событие в НЕ-running прогоне → conflict (409 на HTTP-уровне), не крашит", async () => {
  const { store } = makeStoreWithRun({ status: "passed" });
  const events = parseRunEvents({
    type: "console",
    payload: { level: "error", text: "поздний браузерный ивент" },
  });
  assert.ok(events);
  const result = await applyRunEvents(store, 1, events!);
  assert.equal(result, "conflict");
});

test("applyRunEvents: пустой массив → ok, ничего не пишет", async () => {
  const { store, runEvents } = makeStoreWithRun();
  assert.equal(await applyRunEvents(store, 1, []), "ok");
  assert.equal(runEvents.docs.length, 0);
});

test("applyRunEvents: неизвестный seq → not-found, не-running → conflict", async () => {
  const { store } = makeStoreWithRun({ status: "queued" });
  assert.equal(
    await applyRunEvents(store, 999, [{ type: "run-begin", total: 1 }]),
    "not-found",
  );
  assert.equal(
    await applyRunEvents(store, 1, [{ type: "run-begin", total: 1 }]),
    "conflict",
  );
});

// ── GET /runs/:seq/log: пагинация/onlyErrors ────────────────────────────────

async function startApi(runEvents: FakeCollection): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const runs = new FakeCollection();
  runs.docs.push({
    _id: new ObjectId(),
    seq: 1,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "passed",
    createdAt: new Date(),
  });
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store: { runs, runEvents } as unknown as Store,
      runner: {} as unknown as RunnerType,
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

/** Наполняет run_events N последовательными записями для seq=1. */
function seedEvents(
  runEvents: FakeCollection,
  n: number,
  withErrorEvery = 0,
): void {
  for (let i = 0; i < n; i++) {
    runEvents.docs.push({
      _id: new ObjectId(),
      seq: 1,
      ts: new Date(2026, 0, 1, 0, 0, i),
      type: "step-end",
      payload:
        withErrorEvery > 0 && i % withErrorEvery === 0
          ? { title: `шаг ${i}`, error: "boom" }
          : { title: `шаг ${i}` },
    });
  }
}

test("GET /runs/:seq/log: базовая выдача по возрастанию + limit", async () => {
  const runEvents = new FakeCollection();
  seedEvents(runEvents, 5);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/log?limit=3`);
    const body = (await res.json()) as {
      events: Array<{ id: string; payload: { title: string } }>;
      hasMore: boolean;
    };
    assert.equal(res.status, 200);
    assert.equal(body.events.length, 3);
    assert.equal(body.events[0]?.payload.title, "шаг 0");
    assert.equal(body.events[2]?.payload.title, "шаг 2");
    assert.equal(body.hasMore, true);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/log: after=<id> продолжает с нужного места", async () => {
  const runEvents = new FakeCollection();
  seedEvents(runEvents, 5);
  const api = await startApi(runEvents);
  try {
    const first = await fetch(`${api.url}/api/v1/qa/runs/1/log?limit=2`);
    const firstBody = (await first.json()) as { nextAfter: string };
    const second = await fetch(
      `${api.url}/api/v1/qa/runs/1/log?after=${firstBody.nextAfter}&limit=2`,
    );
    const secondBody = (await second.json()) as {
      events: Array<{ payload: { title: string } }>;
      hasMore: boolean;
    };
    assert.equal(secondBody.events.length, 2);
    assert.equal(secondBody.events[0]?.payload.title, "шаг 2");
    assert.equal(secondBody.events[1]?.payload.title, "шаг 3");
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/log: дефолтный limit=300, максимум 500", async () => {
  const runEvents = new FakeCollection();
  seedEvents(runEvents, 10);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/log?limit=99999`);
    const body = (await res.json()) as { events: unknown[]; hasMore: boolean };
    assert.equal(body.events.length, 10);
    assert.equal(body.hasMore, false);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/log: onlyErrors=1 отдаёт только события с ошибкой", async () => {
  const runEvents = new FakeCollection();
  seedEvents(runEvents, 6, 3); // ошибка на i=0 и i=3
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/log?onlyErrors=1&limit=100`,
    );
    const body = (await res.json()) as {
      events: Array<{ payload: { title: string; error?: string } }>;
    };
    assert.equal(body.events.length, 2);
    assert.ok(body.events.every((e) => e.payload.error === "boom"));
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/log: невалидный after → 400", async () => {
  const runEvents = new FakeCollection();
  const api = await startApi(runEvents);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/log?after=not-an-id`);
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

// ── GET /runs/:seq/events: фильтр по channel (задача #19) ───────────────────

/** Наполняет run_events смесью типов (step-журнал + браузерная наблюдаемость). */
function seedMixedChannelEvents(runEvents: FakeCollection): void {
  const rows: Array<{ type: string; payload: Record<string, unknown> }> = [
    { type: "test-begin", payload: { title: "t", project: "p" } },
    {
      type: "step-end",
      payload: {
        testTitle: "t",
        project: "p",
        title: "Click",
        category: "pw:api",
        durationMs: 1,
        depth: 0,
      },
    },
    { type: "console", payload: { level: "error", text: "boom" } },
    { type: "console", payload: { level: "log", text: "just info" } },
    {
      type: "network",
      payload: { method: "GET", url: "https://x.test/a", status: 200 },
    },
    {
      type: "network",
      payload: { method: "GET", url: "https://x.test/b", status: 500 },
    },
    {
      type: "sse",
      payload: { url: "https://x.test/stream", phase: "open" },
    },
    {
      type: "test-end",
      payload: { title: "t", project: "p", status: "failed", durationMs: 5 },
    },
  ];
  for (const row of rows) {
    runEvents.docs.push({
      _id: new ObjectId(),
      seq: 1,
      ts: new Date(),
      type: row.type,
      payload: row.payload,
    });
  }
}

test("GET /runs/:seq/events: channel=console отдаёт только console-события", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=console&limit=100`,
    );
    const body = (await res.json()) as {
      events: Array<{ type: string; payload: { text: string } }>;
    };
    assert.equal(res.status, 200);
    assert.equal(body.events.length, 2);
    assert.ok(body.events.every((e) => e.type === "console"));
    assert.deepEqual(
      body.events.map((e) => e.payload.text),
      ["boom", "just info"],
    );
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: channel=network отдаёт только network-события", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=network&limit=100`,
    );
    const body = (await res.json()) as {
      events: Array<{ type: string; payload: { url: string } }>;
    };
    assert.equal(body.events.length, 2);
    assert.ok(body.events.every((e) => e.type === "network"));
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: channel=sse отдаёт только sse-события", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=sse&limit=100`,
    );
    const body = (await res.json()) as { events: Array<{ type: string }> };
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0]?.type, "sse");
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: channel=step отдаёт test-begin/test-end/step-end (без console/network/sse)", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=step&limit=100`,
    );
    const body = (await res.json()) as { events: Array<{ type: string }> };
    assert.equal(body.events.length, 3);
    assert.deepEqual(
      body.events.map((e) => e.type),
      ["test-begin", "step-end", "test-end"],
    );
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: без channel отдаёт весь журнал (как /runs/:seq/log)", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents);
  const api = await startApi(runEvents);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/events?limit=100`);
    const body = (await res.json()) as { events: unknown[] };
    assert.equal(body.events.length, 8);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: невалидный channel → 400", async () => {
  const runEvents = new FakeCollection();
  const api = await startApi(runEvents);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/events?channel=boom`);
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: пагинация after/limit — та же семантика, что у /log", async () => {
  const runEvents = new FakeCollection();
  seedMixedChannelEvents(runEvents); // 2 network-события
  const api = await startApi(runEvents);
  try {
    const first = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=network&limit=1`,
    );
    const firstBody = (await first.json()) as {
      events: Array<{ payload: { url: string } }>;
      nextAfter: string;
      hasMore: boolean;
    };
    assert.equal(firstBody.events.length, 1);
    assert.equal(firstBody.hasMore, true);
    assert.equal(firstBody.events[0]?.payload.url, "https://x.test/a");

    const second = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?channel=network&after=${firstBody.nextAfter}&limit=100`,
    );
    const secondBody = (await second.json()) as {
      events: Array<{ payload: { url: string } }>;
      hasMore: boolean;
    };
    assert.equal(secondBody.events.length, 1);
    assert.equal(secondBody.events[0]?.payload.url, "https://x.test/b");
    assert.equal(secondBody.hasMore, false);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/events: невалидный after → 400", async () => {
  const runEvents = new FakeCollection();
  const api = await startApi(runEvents);
  try {
    const res = await fetch(
      `${api.url}/api/v1/qa/runs/1/events?after=not-an-id`,
    );
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

// ── Ретенция: чистит run_events по seq вместе с артефактами ─────────────────

test("Runner.applyRetention: чистит run_events прогонов сверх лимита ретенции", async () => {
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  // 3 старых прогона с артефактами (seq 1..3) + 2 свежих (seq 4..5).
  for (let seq = 1; seq <= 5; seq++) {
    runs.docs.push({
      _id: new ObjectId(),
      seq,
      suite: "daily",
      env: "dev",
      platforms: "",
      trigger: { type: "api" },
      status: "passed",
      createdAt: new Date(),
      artifactsPath: `/tmp/qa-retention-test/${seq}`,
    });
    runEvents.docs.push({
      _id: new ObjectId(),
      seq,
      ts: new Date(),
      type: "step-end",
      payload: { title: `шаг прогона ${seq}` },
    });
  }
  const store = { runs, runEvents } as unknown as Store;
  const runner = new Runner(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 2, // держим только 2 самых свежих (seq 5 и 4)
  });
  await (
    runner as unknown as { applyRetention(): Promise<void> }
  ).applyRetention();

  // Артефакты сняты у старых (seq 1..3), run_events этих прогонов удалены.
  const remainingSeqs = runEvents.docs.map((d) => d.seq).sort();
  assert.deepEqual(remainingSeqs, [4, 5]);
  const oldRun = runs.docs.find((r) => r.seq === 1);
  assert.equal("artifactsPath" in oldRun!, false);
  const freshRun = runs.docs.find((r) => r.seq === 5);
  assert.equal(freshRun?.artifactsPath, "/tmp/qa-retention-test/5");
});

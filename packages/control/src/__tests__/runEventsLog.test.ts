/**
 * Юнит-тесты полного журнала шагов прогона (qa_db.run_events):
 * parseRunEvent/parseRunEvents (в т.ч. `step-end` и приём массива),
 * applyRunEvents (batch insertMany), GET /runs/:seq/log (пагинация/onlyErrors)
 * и ретенция (Runner.applyRetention чистит run_events по seq).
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
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store: { runEvents } as unknown as Store,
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

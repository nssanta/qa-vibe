import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { scenarioStages } from "../runner/runner.js";
import { applyRunEvent, parseRunEvent } from "../runner/events.js";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { RunDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

// ── scenarioStages: резолв id → стадии ────────────────────────────────────────

const CATALOG = {
  suites: {},
  scenarios: [
    { id: "g1", kind: "auto", sourceFile: "tests/web/g1.spec.ts" },
    { id: "g2", kind: "auto", sourceFile: "tests/web/g1.spec.ts" }, // тот же файл
    { id: "a1", kind: "auto", sourceFile: "tests/web/auth/a1.spec.ts" },
    { id: "m1", kind: "manual" }, // ручной — без файла
  ],
};

test("scenarioStages: делит на гостевую (w4) и авторизованную (w1) стадии", () => {
  const { stages, unknownIds } = scenarioStages(["g1", "g2", "a1"], CATALOG);
  assert.equal(stages.length, 2);
  // Гостевая стадия: уникализированный файл, workers=4.
  assert.deepEqual(stages[0]?.args, ["tests/web/g1.spec.ts"]);
  assert.equal(stages[0]?.workers, 4);
  // Авторизованная стадия: файл + --project=web-auth, workers=1.
  assert.deepEqual(stages[1]?.args, [
    "tests/web/auth/a1.spec.ts",
    "--project=web-auth",
  ]);
  assert.equal(stages[1]?.workers, 1);
  assert.deepEqual(unknownIds, []);
});

test("scenarioStages: неизвестные и ручные id уходят в unknownIds", () => {
  const { stages, unknownIds } = scenarioStages(["g1", "m1", "nope"], CATALOG);
  assert.equal(stages.length, 1);
  assert.deepEqual(stages[0]?.args, ["tests/web/g1.spec.ts"]);
  assert.deepEqual(unknownIds, ["m1", "nope"]);
});

test("scenarioStages: одни только невалидные id → пустые стадии", () => {
  const { stages, unknownIds } = scenarioStages(["m1", "x"], CATALOG);
  assert.equal(stages.length, 0);
  assert.deepEqual(unknownIds, ["m1", "x"]);
});

// ── parseRunEvent: валидация ──────────────────────────────────────────────────

test("parseRunEvent: валидные и невалидные тела", () => {
  assert.deepEqual(parseRunEvent({ type: "run-begin", total: 5 }), {
    type: "run-begin",
    total: 5,
  });
  assert.equal(parseRunEvent({ type: "run-begin" }), null);
  assert.equal(parseRunEvent({ type: "test-begin", title: "t" }), null);
  assert.deepEqual(
    parseRunEvent({
      type: "test-end",
      title: "t",
      project: "web-guest",
      status: "passed",
      durationMs: 12,
      scenarioId: "web.x",
    }),
    {
      type: "test-end",
      title: "t",
      project: "web-guest",
      status: "passed",
      durationMs: 12,
      scenarioId: "web.x",
    },
  );
  // Невалидный статус.
  assert.equal(
    parseRunEvent({
      type: "test-end",
      title: "t",
      project: "p",
      status: "boom",
      durationMs: 1,
    }),
    null,
  );
  assert.equal(parseRunEvent(null), null);
  assert.equal(parseRunEvent({ type: "unknown" }), null);
});

// ── applyRunEvent: атомарные обновления прогресса ─────────────────────────────

/** Стор поверх in-memory коллекции с одним running-прогоном (seq=1). */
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

test("applyRunEvent: run-begin складывает total по стадиям", async () => {
  const { store, runs } = makeStoreWithRun();
  assert.equal(
    await applyRunEvent(store, 1, { type: "run-begin", total: 3 }),
    "ok",
  );
  assert.equal(
    await applyRunEvent(store, 1, { type: "run-begin", total: 2 }),
    "ok",
  );
  const progress = runs.docs[0]?.progress as RunDoc["progress"];
  assert.equal(progress?.total, 5);
  assert.equal(progress?.done, 0);
});

test("applyRunEvent: test-begin/test-end двигают current, done, perTest", async () => {
  const { store, runs } = makeStoreWithRun();
  await applyRunEvent(store, 1, {
    type: "test-begin",
    title: "Чат",
    project: "web-guest",
    scenarioId: "web.chat",
  });
  let progress = runs.docs[0]?.progress as RunDoc["progress"];
  assert.deepEqual(progress?.current, {
    title: "Чат",
    project: "web-guest",
    scenarioId: "web.chat",
  });

  await applyRunEvent(store, 1, {
    type: "test-end",
    title: "Чат",
    project: "web-guest",
    scenarioId: "web.chat",
    status: "passed",
    durationMs: 42,
  });
  progress = runs.docs[0]?.progress as RunDoc["progress"];
  assert.equal(progress?.done, 1);
  const perTest = runs.docs[0]?.perTest as RunDoc["perTest"];
  assert.equal(perTest?.length, 1);
  assert.equal(perTest?.[0]?.status, "passed");
  assert.equal(perTest?.[0]?.durationMs, 42);
  assert.equal(perTest?.[0]?.scenarioId, "web.chat");
});

test("applyRunEvent: perTest ограничен $slice -500", async () => {
  // Пред-заполняем 500 записей — новый push должен вытеснить самый старый.
  const seed = Array.from({ length: 500 }, (_, i) => ({
    title: `t${i}`,
    project: "web-guest",
    status: "passed" as const,
    durationMs: i,
  }));
  const { store, runs } = makeStoreWithRun({ perTest: seed });
  await applyRunEvent(store, 1, {
    type: "test-end",
    title: "новый",
    project: "web-guest",
    status: "failed",
    durationMs: 999,
  });
  const perTest = runs.docs[0]?.perTest as RunDoc["perTest"];
  assert.equal(perTest?.length, 500);
  // Самый старый (t0) вытеснен, новый — последний.
  assert.equal(perTest?.[0]?.title, "t1");
  assert.equal(perTest?.[perTest.length - 1]?.title, "новый");
});

test("applyRunEvent: неизвестный seq → not-found, не-running → conflict", async () => {
  const { store } = makeStoreWithRun({ status: "queued" });
  assert.equal(
    await applyRunEvent(store, 999, { type: "run-begin", total: 1 }),
    "not-found",
  );
  assert.equal(
    await applyRunEvent(store, 1, { type: "run-begin", total: 1 }),
    "conflict",
  );
});

// ── POST /runs: валидация (suite XOR/AND scenarios) ───────────────────────────

/** Поднимает express с apiRouter и фейковым раннером; возвращает базовый URL. */
async function startApi(): Promise<{
  url: string;
  calls: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const calls: Array<Record<string, unknown>> = [];
  const runner = {
    enqueue: async (input: Record<string, unknown>) => {
      calls.push(input);
      return { seq: 1, status: "queued" } as RunDoc;
    },
  } as unknown as Runner;
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store: {} as unknown as Store,
      runner,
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
    calls,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function postRuns(
  url: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${url}/api/v1/qa/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

test("POST /runs: без env → 400", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, { suite: "daily" });
    assert.equal(status, 400);
  } finally {
    await api.close();
  }
});

test("POST /runs: без suite и без scenarios → 400", async () => {
  const api = await startApi();
  try {
    const r1 = await postRuns(api.url, { env: "dev" });
    assert.equal(r1.status, 400);
    // Пустой массив scenarios не считается заданным.
    const r2 = await postRuns(api.url, { env: "dev", scenarios: [] });
    assert.equal(r2.status, 400);
  } finally {
    await api.close();
  }
});

test("POST /runs: только suite → 201", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, { suite: "daily", env: "dev" });
    assert.equal(status, 201);
    assert.equal(api.calls[0]?.suite, "daily");
    assert.equal(api.calls[0]?.scenarios, undefined);
  } finally {
    await api.close();
  }
});

test("POST /runs: live=true передаётся в enqueue (живой прогон)", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, {
      suite: "daily",
      env: "dev",
      live: true,
    });
    assert.equal(status, 201);
    assert.equal(api.calls[0]?.live, true);
  } finally {
    await api.close();
  }
});

test("POST /runs: live не задан → в enqueue не передаётся", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, { suite: "daily", env: "dev" });
    assert.equal(status, 201);
    assert.equal(api.calls[0]?.live, undefined);
  } finally {
    await api.close();
  }
});

test("POST /runs: только scenarios → 201", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, {
      env: "dev",
      scenarios: ["custom.chat", " ", "custom.settings"],
    });
    assert.equal(status, 201);
    // Пустые строки отфильтрованы.
    assert.deepEqual(api.calls[0]?.scenarios, [
      "custom.chat",
      "custom.settings",
    ]);
    assert.equal(api.calls[0]?.suite, undefined);
  } finally {
    await api.close();
  }
});

test("POST /runs: suite и свои scenarios передаются вместе", async () => {
  const api = await startApi();
  try {
    const { status } = await postRuns(api.url, {
      suite: "daily",
      env: "dev",
      scenarios: ["custom.chat"],
    });
    assert.equal(status, 201);
    assert.equal(api.calls[0]?.suite, "daily");
    assert.deepEqual(api.calls[0]?.scenarios, ["custom.chat"]);
  } finally {
    await api.close();
  }
});

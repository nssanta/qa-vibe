import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { RunDoc, RunTestResult } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** Собирает Store поверх FakeCollection (runs + known_issues). */
function makeStore(): {
  store: Store;
  runs: FakeCollection;
  knownIssues: FakeCollection;
} {
  const runs = new FakeCollection();
  const knownIssues = new FakeCollection();
  const store = { runs, knownIssues } as unknown as Store;
  return { store, runs, knownIssues };
}

/** Поднимает express с apiRouter поверх переданного стора. */
async function startApi(store: Store): Promise<{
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

/** Компактный конструктор результата теста для тестов. */
function t(
  overrides: Partial<RunTestResult> & Pick<RunTestResult, "title" | "status">,
): RunTestResult {
  return { project: "web-guest", durationMs: 10, ...overrides };
}

/** Добавляет прогон в FakeCollection напрямую (без раннера). */
async function seedRun(
  runs: FakeCollection,
  doc: Partial<RunDoc> & Pick<RunDoc, "seq" | "suite" | "env" | "status">,
): Promise<void> {
  await runs.insertOne({
    platforms: "",
    trigger: { type: "api" },
    createdAt: new Date(),
    ...doc,
  } as unknown as Record<string, unknown>);
}

async function getJson(
  url: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url);
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

// ── GET /runs/:seq/diff ────────────────────────────────────────────────────

test("GET /runs/:seq/diff: against=prev — сравнение с предыдущим completed-прогоном той же suite+env", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [t({ scenarioId: "a", title: "A", status: "passed" })],
  });
  await seedRun(runs, {
    seq: 2,
    suite: "daily",
    env: "dev",
    status: "failed",
    perTest: [t({ scenarioId: "a", title: "A", status: "failed" })],
  });
  const api = await startApi(store);
  try {
    const { status, json } = await getJson(`${api.url}/api/v1/qa/runs/2/diff`);
    assert.equal(status, 200);
    assert.equal((json.baseline as Record<string, unknown>)?.seq, 1);
    const diff = json.diff as { newlyFailed: unknown[] };
    assert.equal(diff.newlyFailed.length, 1);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/diff: первый прогон suite+env — baseline null, диффу это не мешает", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "failed",
    perTest: [t({ scenarioId: "a", title: "A", status: "failed" })],
  });
  const api = await startApi(store);
  try {
    const { status, json } = await getJson(`${api.url}/api/v1/qa/runs/1/diff`);
    assert.equal(status, 200);
    assert.equal(json.baseline, null);
    const diff = json.diff as { newlyFailed: { testId: string }[] };
    assert.equal(diff.newlyFailed.length, 1);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/diff: against=golden без назначенного golden → 404", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [],
  });
  const api = await startApi(store);
  try {
    const { status } = await getJson(
      `${api.url}/api/v1/qa/runs/1/diff?against=golden`,
    );
    assert.equal(status, 404);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/diff: against=<seq> — сравнение с явным прогоном", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [t({ scenarioId: "a", title: "A", status: "failed" })],
  });
  await seedRun(runs, {
    seq: 5,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [t({ scenarioId: "a", title: "A", status: "passed" })],
  });
  const api = await startApi(store);
  try {
    const { status, json } = await getJson(
      `${api.url}/api/v1/qa/runs/5/diff?against=1`,
    );
    assert.equal(status, 200);
    const diff = json.diff as { fixed: { testId: string }[] };
    assert.equal(diff.fixed.length, 1);
    assert.equal(diff.fixed[0]?.testId, "a");
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/diff: несуществующий seq → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status } = await getJson(`${api.url}/api/v1/qa/runs/999/diff`);
    assert.equal(status, 404);
  } finally {
    await api.close();
  }
});

// ── POST /runs/:seq/golden ──────────────────────────────────────────────────

test("POST /runs/:seq/golden: установка снимает golden с прежнего той же suite+env", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, { seq: 1, suite: "daily", env: "dev", status: "passed" });
  await seedRun(runs, { seq: 2, suite: "daily", env: "dev", status: "passed" });
  const api = await startApi(store);
  try {
    let res = await fetch(`${api.url}/api/v1/qa/runs/1/golden`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ golden: true }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${api.url}/api/v1/qa/runs/2/golden`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ golden: true }),
    });
    assert.equal(res.status, 200);

    const run1 = await store.runs.findOne({ seq: 1 });
    const run2 = await store.runs.findOne({ seq: 2 });
    assert.equal(run1?.golden, false);
    assert.equal(run2?.golden, true);
  } finally {
    await api.close();
  }
});

test("POST /runs/:seq/golden: golden=false снимает флаг", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "passed",
    golden: true,
  });
  const api = await startApi(store);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/golden`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ golden: false }),
    });
    assert.equal(res.status, 200);
    const run1 = await store.runs.findOne({ seq: 1 });
    assert.equal(run1?.golden, false);
  } finally {
    await api.close();
  }
});

// ── GET /flaky ───────────────────────────────────────────────────────────────

test("GET /flaky: считает score по окну последних completed-прогонов", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [t({ scenarioId: "a", title: "A", status: "passed" })],
  });
  await seedRun(runs, {
    seq: 2,
    suite: "daily",
    env: "dev",
    status: "failed",
    perTest: [t({ scenarioId: "a", title: "A", status: "failed" })],
  });
  await seedRun(runs, {
    seq: 3,
    suite: "daily",
    env: "dev",
    status: "passed",
    perTest: [t({ scenarioId: "a", title: "A", status: "passed" })],
  });
  const api = await startApi(store);
  try {
    const { status, json } = await getJson(
      `${api.url}/api/v1/qa/flaky?window=20&env=dev`,
    );
    assert.equal(status, 200);
    assert.equal(json.runsUsed, 3);
    const flaky = json.flaky as { testId: string; flips: number }[];
    assert.equal(flaky[0]?.testId, "a");
    assert.equal(flaky[0]?.flips, 2);
  } finally {
    await api.close();
  }
});

test("GET /flaky: пустая история (нет прогонов) → пустой список", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await getJson(`${api.url}/api/v1/qa/flaky`);
    assert.equal(status, 200);
    assert.deepEqual(json.flaky, []);
    assert.equal(json.runsUsed, 0);
  } finally {
    await api.close();
  }
});

// ── Known issues ─────────────────────────────────────────────────────────────

test("POST /known-issues → создаёт активную запись; DELETE деактивирует (не удаляет)", async () => {
  const { store, knownIssues } = makeStore();
  const api = await startApi(store);
  try {
    const createRes = await fetch(`${api.url}/api/v1/qa/known-issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        testId: "a",
        reason: "флейки сеть",
        link: "https://x",
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { issue: { _id: string } };
    const id = created.issue._id;

    let list = await getJson(`${api.url}/api/v1/qa/known-issues`);
    assert.equal((list.json.issues as unknown[]).length, 1);

    const delRes = await fetch(`${api.url}/api/v1/qa/known-issues/${id}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);

    // Документ остался (физически не удалён), но помечен неактивным.
    assert.equal(knownIssues.docs.length, 1);
    assert.equal(knownIssues.docs[0]?.active, false);

    list = await getJson(`${api.url}/api/v1/qa/known-issues?active=true`);
    assert.equal((list.json.issues as unknown[]).length, 0);
  } finally {
    await api.close();
  }
});

test("POST /known-issues: без testId/reason → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/known-issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "без testId" }),
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq: аннотирует failed-результаты активным known issue, статус прогона не меняет", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "failed",
    perTest: [
      t({ scenarioId: "a", title: "A", status: "failed" }),
      t({ scenarioId: "b", title: "B", status: "passed" }),
    ],
  });
  const api = await startApi(store);
  try {
    await fetch(`${api.url}/api/v1/qa/known-issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ testId: "a", reason: "известный баг" }),
    });

    const { status, json } = await getJson(`${api.url}/api/v1/qa/runs/1`);
    assert.equal(status, 200);
    const run = json.run as { status: string; perTest: RunTestResult[] };
    assert.equal(run.status, "failed"); // сводка не меняется
    assert.equal(run.perTest[0]?.knownIssue?.reason, "известный баг");
    assert.equal(run.perTest[1]?.knownIssue, undefined); // passed — не аннотируется
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq: деактивированный known issue больше не аннотирует", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, {
    seq: 1,
    suite: "daily",
    env: "dev",
    status: "failed",
    perTest: [t({ scenarioId: "a", title: "A", status: "failed" })],
  });
  const api = await startApi(store);
  try {
    const createRes = await fetch(`${api.url}/api/v1/qa/known-issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ testId: "a", reason: "было" }),
    });
    const created = (await createRes.json()) as { issue: { _id: string } };
    await fetch(`${api.url}/api/v1/qa/known-issues/${created.issue._id}`, {
      method: "DELETE",
    });

    const { json } = await getJson(`${api.url}/api/v1/qa/runs/1`);
    const run = json.run as { perTest: RunTestResult[] };
    assert.equal(run.perTest[0]?.knownIssue, undefined);
  } finally {
    await api.close();
  }
});

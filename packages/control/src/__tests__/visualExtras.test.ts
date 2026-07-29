/** Юнит-тесты визуальных проверок, invalidate сессии и bulk-диагнозов. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { PNG } from "pngjs";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** PNG сплошного цвета в base64. */
function makePng(w: number, h: number, rgb: [number, number, number]): string {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    png.data[o] = rgb[0];
    png.data[o + 1] = rgb[1];
    png.data[o + 2] = rgb[2];
    png.data[o + 3] = 255;
  }
  return PNG.sync.write(png).toString("base64");
}

function makeStore(): {
  store: Store;
  runs: FakeCollection;
  visualBaselines: FakeCollection;
  aiDiagnoses: FakeCollection;
} {
  const runs = new FakeCollection();
  const visualBaselines = new FakeCollection();
  const aiDiagnoses = new FakeCollection();
  const store = {
    runs,
    visualBaselines,
    aiDiagnoses,
  } as unknown as Store;
  return { store, runs, visualBaselines, aiDiagnoses };
}

async function startApi(
  store: Store,
  vault?: Vault,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: (vault ?? ({} as unknown as Vault)) as Vault,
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

async function seedRun(runs: FakeCollection, seq: number): Promise<void> {
  await runs.insertOne({
    seq,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "running",
    createdAt: new Date(),
  });
}

test("visual: первый кадр → эталон; идентичный → passed", async () => {
  const { store, runs, visualBaselines } = makeStore();
  await seedRun(runs, 1);
  const api = await startApi(store);
  const img = makePng(4, 4, [255, 255, 255]);
  try {
    const first = await req(
      `${api.url}/api/v1/qa/internal/runs/1/visual`,
      "POST",
      {
        name: "home",
        dataBase64: img,
        maxDiffRatio: 0.05,
      },
    );
    assert.equal(first.status, 200);
    assert.equal(
      (first.json.result as { baselineCreated: boolean }).baselineCreated,
      true,
    );
    assert.equal(visualBaselines.docs.length, 1);

    const second = await req(
      `${api.url}/api/v1/qa/internal/runs/1/visual`,
      "POST",
      { name: "home", dataBase64: img, maxDiffRatio: 0.05 },
    );
    const r = second.json.result as { passed: boolean; diffRatio: number };
    assert.equal(r.passed, true);
    assert.equal(r.diffRatio, 0);
  } finally {
    await api.close();
  }
});

test("visual: разный кадр → passed=false, результат в прогоне", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, 2);
  const api = await startApi(store);
  try {
    await req(`${api.url}/api/v1/qa/internal/runs/2/visual`, "POST", {
      name: "page",
      dataBase64: makePng(4, 4, [0, 0, 0]),
      maxDiffRatio: 0.05,
    });
    const diff = await req(
      `${api.url}/api/v1/qa/internal/runs/2/visual`,
      "POST",
      {
        name: "page",
        dataBase64: makePng(4, 4, [255, 255, 255]),
        maxDiffRatio: 0.05,
      },
    );
    const r = diff.json.result as { passed: boolean; diffRatio: number };
    assert.equal(r.passed, false);
    assert.ok(r.diffRatio > 0.5);

    // В прогоне два результата: запись создания эталона + запись сравнения.
    const view = await req(`${api.url}/api/v1/qa/runs/2/visual`, "GET");
    assert.equal((view.json.checks as unknown[]).length, 2);
  } finally {
    await api.close();
  }
});

test("visual: разные размеры → dimsMismatch, passed=false", async () => {
  const { store, runs } = makeStore();
  await seedRun(runs, 3);
  const api = await startApi(store);
  try {
    await req(`${api.url}/api/v1/qa/internal/runs/3/visual`, "POST", {
      name: "sz",
      dataBase64: makePng(4, 4, [10, 20, 30]),
    });
    const diff = await req(
      `${api.url}/api/v1/qa/internal/runs/3/visual`,
      "POST",
      { name: "sz", dataBase64: makePng(2, 2, [10, 20, 30]) },
    );
    const r = diff.json.result as { passed: boolean; dimsMismatch: boolean };
    assert.equal(r.dimsMismatch, true);
    assert.equal(r.passed, false);
  } finally {
    await api.close();
  }
});

test("visual: список эталонов и удаление", async () => {
  const { store, runs, visualBaselines } = makeStore();
  await seedRun(runs, 4);
  const api = await startApi(store);
  try {
    await req(`${api.url}/api/v1/qa/internal/runs/4/visual`, "POST", {
      name: "b1",
      dataBase64: makePng(3, 3, [1, 2, 3]),
    });
    const list = await req(`${api.url}/api/v1/qa/visual/baselines`, "GET");
    assert.equal((list.json.baselines as unknown[]).length, 1);
    const id = (list.json.baselines as { _id: string }[])[0]!._id;

    const del = await req(
      `${api.url}/api/v1/qa/visual/baselines/${id}`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(visualBaselines.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("PATCH /vault/sessions/:id/invalidate", async () => {
  const { store } = makeStore();
  const vault = {
    markSessionInvalid: async (id: string) => id === "good",
  } as unknown as Vault;
  const api = await startApi(store, vault);
  try {
    const ok = await req(
      `${api.url}/api/v1/qa/vault/sessions/good/invalidate`,
      "PATCH",
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);

    const bad = await req(
      `${api.url}/api/v1/qa/vault/sessions/bad/invalidate`,
      "PATCH",
    );
    assert.equal(bad.status, 404);
  } finally {
    await api.close();
  }
});

test("GET /runs/:seq/diagnoses: bulk из кэша", async () => {
  const { store, aiDiagnoses, runs } = makeStore();
  await runs.insertOne({
    seq: 7,
    suite: "daily",
    env: "dev",
    status: "failed",
    createdAt: new Date(),
  });
  await aiDiagnoses.insertOne({
    runSeq: 7,
    testId: "a",
    diagnosis: "d1",
    model: "m",
    createdAt: new Date(),
  });
  await aiDiagnoses.insertOne({
    runSeq: 7,
    testId: "b",
    diagnosis: "d2",
    model: "m",
    createdAt: new Date(),
  });
  await aiDiagnoses.insertOne({
    runSeq: 8,
    testId: "c",
    diagnosis: "d3",
    model: "m",
    createdAt: new Date(),
  });
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/runs/7/diagnoses`, "GET");
    assert.equal(res.status, 200);
    assert.equal((res.json.diagnoses as unknown[]).length, 2);
  } finally {
    await api.close();
  }
});

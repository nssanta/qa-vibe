/**
 * Юнит-тесты резолвера источника логов (`observability/resolveLogSource.ts`,
 * задача #42): приоритет `TargetProfile.logSource` активного проекта над
 * фолбэком на process-env, явное `provider:"none"` БЕЗ фолбэка, терпимость к
 * неполному тестовому стору (нет коллекций projects/settings).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import {
  TargetLogSourceError,
  resolveLogSource,
} from "../observability/resolveLogSource.js";
import { FakeCollection } from "./fakeMongo.js";

const ENV_DEV = {
  QA_GRAFANA_URL_DEV: "https://grafana.atlas.example.test",
  QA_GRAFANA_USER_DEV: "admin",
  QA_GRAFANA_PASSWORD_DEV: "pass",
  QA_LOKI_UID: "P8E80F9AEF21F6940",
  QA_LOKI_SUFFIX_DEV: "-dev",
};

function fakeFetchOk(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    })) as unknown as typeof fetch;
}

function makeStore(): {
  store: Store;
  projects: FakeCollection;
  settings: FakeCollection;
} {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const store = { projects, settings } as unknown as Store;
  return { store, projects, settings };
}

test("resolveLogSource: неполный стор (нет projects/settings) + env сконфигурирован → фолбэк на env", async () => {
  const bareStore = {} as unknown as Store;
  const resolved = await resolveLogSource(
    bareStore,
    "dev",
    ENV_DEV,
    fakeFetchOk(),
  );
  assert.ok(resolved);
  assert.equal(resolved?.source, "env");
});

test("resolveLogSource: неполный стор + env НЕ сконфигурирован → null", async () => {
  const bareStore = {} as unknown as Store;
  const resolved = await resolveLogSource(bareStore, "dev", {}, fakeFetchOk());
  assert.equal(resolved, null);
});

test("resolveLogSource: активный проект есть, но ни одна цель не совпадает по env → фолбэк на env", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [
      {
        id: "t1",
        name: "Прод",
        env: "prod",
        webUrl: "https://w",
        apiUrl: "https://a",
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const resolved = await resolveLogSource(store, "dev", ENV_DEV, fakeFetchOk());
  assert.equal(resolved?.source, "env");
});

test("resolveLogSource: цель совпадает по env, но logSource не задан (аддитивное поле) → фолбэк на env", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [
      {
        id: "t1",
        name: "Дев",
        env: "dev",
        webUrl: "https://w",
        apiUrl: "https://a",
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const resolved = await resolveLogSource(store, "dev", ENV_DEV, fakeFetchOk());
  assert.equal(resolved?.source, "env");
});

test("resolveLogSource: цель с logSource provider=grafana-loki → берёт КОНФИГ ЦЕЛИ, даже если env тоже сконфигурирован", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  let seenUrl = "";
  const fetchImpl = (async (url: string) => {
    seenUrl = url;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [
      {
        id: "t1",
        name: "Дев",
        env: "dev",
        webUrl: "https://w",
        apiUrl: "https://a",
        logSource: {
          provider: "grafana-loki",
          url: "https://grafana.own-stack.example",
          user: "u",
          password: "p",
          datasourceUid: "OWN_UID",
        },
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const resolved = await resolveLogSource(store, "dev", ENV_DEV, fetchImpl);
  assert.equal(resolved?.source, "target");
  await resolved!.provider.fetchLogs({
    services: ["svc"],
    from: new Date(),
    to: new Date(),
  });
  assert.ok(seenUrl.startsWith("https://grafana.own-stack.example"));
  assert.ok(seenUrl.includes("OWN_UID"));
});

test("resolveLogSource: цель с logSource provider=loki (без Grafana) → провайдер бьёт напрямую в Loki", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  let seenUrl = "";
  const fetchImpl = (async (url: string) => {
    seenUrl = url;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [
      {
        id: "t1",
        name: "Дев",
        env: "dev",
        webUrl: "https://w",
        apiUrl: "https://a",
        logSource: { provider: "loki", url: "http://loki.internal:3100" },
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const resolved = await resolveLogSource(store, "dev", ENV_DEV, fetchImpl);
  assert.equal(resolved?.source, "target");
  await resolved!.provider.fetchLogs({
    services: ["svc"],
    from: new Date(),
    to: new Date(),
  });
  assert.ok(
    seenUrl.startsWith("http://loki.internal:3100/loki/api/v1/query_range"),
  );
});

test("resolveLogSource: цель с logSource provider=none → null БЕЗ фолбэка на env (явное выключение)", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [
      {
        id: "t1",
        name: "Дев",
        env: "dev",
        webUrl: "https://w",
        apiUrl: "https://a",
        logSource: { provider: "none" },
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const resolved = await resolveLogSource(store, "dev", ENV_DEV, fakeFetchOk());
  assert.equal(resolved, null);
});

test("resolveLogSource: битый passwordEnc цели не падает в env другого стенда", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "p",
    targets: [
      {
        id: "t1",
        env: "dev",
        webUrl: "https://target.example",
        logSource: {
          provider: "grafana-loki",
          url: "https://target-grafana.example",
          user: "qa",
          passwordEnc: "v1:broken",
          datasourceUid: "loki",
        },
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  await assert.rejects(
    () =>
      resolveLogSource(store, "dev", ENV_DEV, fakeFetchOk(), {
        openOpaqueSecret: () => {
          throw new Error("bad ciphertext");
        },
      }),
    TargetLogSourceError,
  );
});

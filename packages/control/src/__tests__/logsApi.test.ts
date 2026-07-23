/**
 * HTTP-тесты `GET /logs` (задача #42, провайдер-абстракция источника логов) +
 * CRUD `PUT`/`DELETE /projects/:id/targets/:targetId/log-source`:
 *  - обратная совместимость: БЕЗ per-target конфига, env сконфигурирован →
 *    поведение идентично прежнему (см. CLAUDE.md §9 — env `QA_GRAFANA_*`);
 *  - валидация `services` (400) и «не сконфигурировано» (503, тот же текст);
 *  - конфиг из ЦЕЛИ активного проекта побеждает env-фолбэк;
 *  - `provider:"none"` цели → 503, даже если env сконфигурирован;
 *  - CRUD `.../log-source`: 400 валидации по провайдеру, 404 на несуществующие
 *    id/targetId, успешный set/clear.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

const ENV_DEV = {
  QA_GRAFANA_URL_DEV: "https://grafana.maracuya.dev",
  QA_GRAFANA_USER_DEV: "admin",
  QA_GRAFANA_PASSWORD_DEV: "pass",
  QA_LOKI_UID: "P8E80F9AEF21F6940",
  QA_LOKI_SUFFIX_DEV: "-dev",
};

function makeStore(): { store: Store; projects: FakeCollection; settings: FakeCollection } {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const store = {
    projects,
    settings,
    overrides: new FakeCollection(),
  } as unknown as Store;
  return { store, projects, settings };
}

async function startApi(
  store: Store,
  fetchImpl?: typeof fetch,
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
      ...(fetchImpl ? { fetchImpl } : {}),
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

/** Временно подменяет реальные process.env переменные и восстанавливает их после теста. */
async function withEnv(
  vars: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) prev[k] = process.env[k];
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// ── GET /logs: валидация базовая ────────────────────────────────────────────

test("GET /logs: без services → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/logs?env=dev`, "GET");
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("GET /logs: ничего не сконфигурировано (ни цель, ни env) → 503 с прежним текстом", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(
      `${api.url}/api/v1/qa/logs?env=dev&services=llm-orchestrator`,
      "GET",
    );
    assert.equal(res.status, 503);
    assert.match(String(res.json.error), /Loki для окружения 'dev' не сконфигурирован/);
  } finally {
    await api.close();
  }
});

// ── GET /logs: обратная совместимость (env-фолбэк) ──────────────────────────

test("GET /logs: БЕЗ per-target конфига, env сконфигурирован (QA_GRAFANA_*/QA_LOKI_*) → работает КАК РАНЬШЕ (200, lines из Loki через Grafana-proxy)", async () => {
  await withEnv(ENV_DEV, async () => {
    const { store } = makeStore();
    let seenUrl = "";
    const fetchImpl = (async (url: string) => {
      seenUrl = url;
      return new Response(
        JSON.stringify({
          data: { result: [{ values: [["1735689600000000000", "hello from env"]] }] },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const api = await startApi(store, fetchImpl);
    try {
      const res = await req(
        `${api.url}/api/v1/qa/logs?env=dev&services=llm-orchestrator&minutes=15`,
        "GET",
      );
      assert.equal(res.status, 200);
      const lines = res.json.lines as { line: string; service: string }[];
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.line, "hello from env");
      assert.equal(lines[0]?.service, "llm-orchestrator-dev"); // суффикс стенда как раньше
      assert.ok(
        seenUrl.startsWith(
          "https://grafana.maracuya.dev/api/datasources/proxy/uid/P8E80F9AEF21F6940/loki/api/v1/query_range?",
        ),
      );
    } finally {
      await api.close();
    }
  });
});

// ── GET /logs: конфиг ЦЕЛИ активного проекта побеждает env ──────────────────

test("GET /logs: цель активного проекта с logSource=grafana-loki (по env) → берёт её, а НЕ process-env, даже если env тоже сконфигурирован", async () => {
  await withEnv(ENV_DEV, async () => {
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
    let seenUrl = "";
    const fetchImpl = (async (url: string) => {
      seenUrl = url;
      return new Response(JSON.stringify({ data: { result: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const api = await startApi(store, fetchImpl);
    try {
      const res = await req(
        `${api.url}/api/v1/qa/logs?env=dev&services=web`,
        "GET",
      );
      assert.equal(res.status, 200);
      assert.ok(seenUrl.startsWith("https://grafana.own-stack.example"));
      assert.ok(seenUrl.includes("OWN_UID"));
    } finally {
      await api.close();
    }
  });
});

test("GET /logs: цель активного проекта с logSource provider=none → 503, БЕЗ фолбэка на env", async () => {
  await withEnv(ENV_DEV, async () => {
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
    const api = await startApi(store);
    try {
      const res = await req(`${api.url}/api/v1/qa/logs?env=dev&services=web`, "GET");
      assert.equal(res.status, 503);
    } finally {
      await api.close();
    }
  });
});

// ── CRUD PUT/DELETE /projects/:id/targets/:targetId/log-source ─────────────

test("PUT .../log-source: невалидный provider → 400", async () => {
  const { store, projects } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    targets: [{ id: "t1", name: "Дев", env: "dev", webUrl: "https://w", apiUrl: "https://a" }],
  });
  const api = await startApi(store);
  try {
    const res = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/t1/log-source`,
      "PUT",
      { provider: "splunk" },
    );
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("PUT .../log-source: provider=grafana-loki без обязательных полей → 400", async () => {
  const { store, projects } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    targets: [{ id: "t1", name: "Дев", env: "dev", webUrl: "https://w", apiUrl: "https://a" }],
  });
  const api = await startApi(store);
  try {
    const res = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/t1/log-source`,
      "PUT",
      { provider: "grafana-loki", url: "https://g" },
    );
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("PUT .../log-source: несуществующий проект/цель → 404", async () => {
  const { store, projects } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    targets: [{ id: "t1", name: "Дев", env: "dev", webUrl: "https://w", apiUrl: "https://a" }],
  });
  const api = await startApi(store);
  try {
    const missingProject = await req(
      `${api.url}/api/v1/qa/projects/${new ObjectId().toHexString()}/targets/t1/log-source`,
      "PUT",
      { provider: "loki", url: "http://loki" },
    );
    assert.equal(missingProject.status, 404);
    const missingTarget = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/nope/log-source`,
      "PUT",
      { provider: "loki", url: "http://loki" },
    );
    assert.equal(missingTarget.status, 404);
  } finally {
    await api.close();
  }
});

test("PUT/DELETE .../log-source: успешный set (loki), затем clear (снимает logSource, GET /logs возвращается к 503)", async () => {
  const { store, projects, settings } = makeStore();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "P",
    createdAt: new Date(),
    isDefault: true,
    targets: [{ id: "t1", name: "Дев", env: "dev", webUrl: "https://w", apiUrl: "https://a" }],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ data: { result: [] } }), { status: 200 })) as unknown as typeof fetch;
  const api = await startApi(store, fetchImpl);
  try {
    const put = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/t1/log-source`,
      "PUT",
      { provider: "loki", url: "http://loki.internal:3100" },
    );
    assert.equal(put.status, 200);
    const target = put.json.target as { logSource?: { provider: string } };
    assert.equal(target.logSource?.provider, "loki");

    const getLogs = await req(`${api.url}/api/v1/qa/logs?env=dev&services=web`, "GET");
    assert.equal(getLogs.status, 200);

    const del = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/t1/log-source`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    const targetAfter = del.json.target as { logSource?: unknown };
    assert.equal(targetAfter.logSource, undefined);

    // Без per-target конфига и без env — снова 503.
    const getLogsAfter = await req(`${api.url}/api/v1/qa/logs?env=dev&services=web`, "GET");
    assert.equal(getLogsAfter.status, 503);
  } finally {
    await api.close();
  }
});

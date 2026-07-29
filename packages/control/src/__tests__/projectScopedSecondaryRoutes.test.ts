/**
 * Regression tests for project isolation on secondary run/agent/visual routes.
 * The primary run/catalog lists were already scoped; these routes must not
 * become an alternate path to another project's data or live controls.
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
import { FakeCollection, type Doc } from "./fakeMongo.js";

interface ScopeFixture {
  store: Store;
  activeProjectId: string;
  foreignProjectId: string;
  runs: FakeCollection;
  runEvents: FakeCollection;
  visualBaselines: FakeCollection;
  aiAgentSessions: FakeCollection;
  aiAgentEvents: FakeCollection;
}

function projectDoc(
  _id: ObjectId,
  name: string,
  isDefault = false,
): Record<string, unknown> {
  return {
    _id,
    name,
    createdAt: new Date(),
    targets: [],
    packRefs: [{ id: "generic-web", version: "1" }],
    ...(isDefault ? { isDefault: true } : {}),
  };
}

function makeScopeFixture(): ScopeFixture {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  const visualBaselines = new FakeCollection();
  const aiAgentSessions = new FakeCollection();
  const aiAgentEvents = new FakeCollection();
  const defaultId = new ObjectId();
  const activeId = new ObjectId();
  const foreignId = new ObjectId();
  const activeProjectId = activeId.toHexString();
  const foreignProjectId = foreignId.toHexString();

  projects.docs.push(
    projectDoc(defaultId, "Default", true),
    projectDoc(activeId, "Active"),
    projectDoc(foreignId, "Foreign"),
  );
  settings.docs.push({
    _id: "active",
    projectId: activeProjectId,
  } as unknown as Doc);

  runs.docs.push(
    {
      _id: new ObjectId(),
      seq: 11,
      suite: "daily",
      env: "dev",
      projectId: activeProjectId,
      platforms: "",
      trigger: { type: "api" },
      status: "running",
      createdAt: new Date(),
      visualChecks: [{ name: "own", passed: true }],
    },
    {
      _id: new ObjectId(),
      seq: 12,
      suite: "daily",
      env: "dev",
      projectId: foreignProjectId,
      platforms: "",
      trigger: { type: "api" },
      status: "running",
      createdAt: new Date(),
      visualChecks: [{ name: "foreign", passed: false }],
    },
  );
  runEvents.docs.push(
    {
      _id: new ObjectId(),
      seq: 11,
      ts: new Date(),
      type: "console",
      payload: { level: "log", text: "own" },
    },
    {
      _id: new ObjectId(),
      seq: 12,
      ts: new Date(),
      type: "console",
      payload: { level: "error", text: "foreign secret" },
    },
  );

  const store = {
    projects,
    settings,
    runs,
    runEvents,
    visualBaselines,
    aiAgentSessions,
    aiAgentEvents,
  } as unknown as Store;
  return {
    store,
    activeProjectId,
    foreignProjectId,
    runs,
    runEvents,
    visualBaselines,
    aiAgentSessions,
    aiAgentEvents,
  };
}

async function startApi(
  store: Store,
): Promise<{ url: string; live: LiveHub; close: () => Promise<void> }> {
  const live = new LiveHub();
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live,
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((resolve) =>
    server.once("listening", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    live,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("run log/events/live input скрывают и не управляют чужим projectId", async () => {
  const fixture = makeScopeFixture();
  const api = await startApi(fixture.store);
  try {
    api.live.begin(11);
    api.live.begin(12);

    const ownLog = await fetch(`${api.url}/api/v1/qa/runs/11/log`);
    assert.equal(ownLog.status, 200);
    const ownLogBody = (await ownLog.json()) as { events: unknown[] };
    assert.equal(ownLogBody.events.length, 1);

    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/runs/12/log`)).status,
      404,
    );
    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/runs/12/events`)).status,
      404,
    );

    const foreignInput = await postJson(
      `${api.url}/api/v1/qa/runs/12/input`,
      { type: "key", text: "x" },
    );
    assert.equal(foreignInput.status, 404);
    assert.deepEqual(api.live.drainInput(12), []);

    const ownInput = await postJson(`${api.url}/api/v1/qa/runs/11/input`, {
      type: "key",
      text: "x",
    });
    assert.equal(ownInput.status, 200);
    assert.deepEqual(api.live.drainInput(11), [{ type: "key", text: "x" }]);
  } finally {
    api.live.end(11);
    api.live.end(12);
    await api.close();
  }
});

test("visual baselines and run visual results are isolated per project", async () => {
  const fixture = makeScopeFixture();
  const ownId = new ObjectId();
  const foreignId = new ObjectId();
  fixture.visualBaselines.docs.push(
    {
      _id: ownId,
      projectId: fixture.activeProjectId,
      name: "existing",
      env: "dev",
      dataBase64: "own",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: foreignId,
      projectId: fixture.foreignProjectId,
      name: "existing",
      env: "dev",
      dataBase64: "foreign",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  );
  const api = await startApi(fixture.store);
  try {
    const list = await fetch(`${api.url}/api/v1/qa/visual/baselines`);
    const listBody = (await list.json()) as {
      baselines: Array<{ projectId?: string }>;
    };
    assert.equal(list.status, 200);
    assert.deepEqual(
      listBody.baselines.map((baseline) => baseline.projectId),
      [fixture.activeProjectId],
    );

    const deleteForeign = await fetch(
      `${api.url}/api/v1/qa/visual/baselines/${foreignId.toHexString()}`,
      { method: "DELETE" },
    );
    assert.equal(deleteForeign.status, 404);
    assert.ok(
      fixture.visualBaselines.docs.some(
        (baseline) => String(baseline._id) === foreignId.toHexString(),
      ),
    );

    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/runs/11/visual`)).status,
      200,
    );
    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/runs/12/visual`)).status,
      404,
    );

    const screenshot = {
      name: "same-name",
      dataBase64: "AA==",
    };
    assert.equal(
      (
        await postJson(
          `${api.url}/api/v1/qa/internal/runs/11/visual`,
          screenshot,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await postJson(
          `${api.url}/api/v1/qa/internal/runs/12/visual`,
          screenshot,
        )
      ).status,
      200,
    );
    const sameName = fixture.visualBaselines.docs.filter(
      (baseline) => baseline.name === "same-name",
    );
    assert.deepEqual(
      sameName.map((baseline) => baseline.projectId).sort(),
      [fixture.activeProjectId, fixture.foreignProjectId].sort(),
    );
  } finally {
    await api.close();
  }
});

test("AI-agent status/events require session ownership by active project", async () => {
  const fixture = makeScopeFixture();
  fixture.aiAgentSessions.docs.push(
    {
      _id: new ObjectId(),
      sessionId: "own-session",
      projectId: fixture.activeProjectId,
      status: "done",
      env: "dev",
      pro: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: new ObjectId(),
      sessionId: "foreign-session",
      projectId: fixture.foreignProjectId,
      status: "done",
      env: "dev",
      pro: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  );
  fixture.aiAgentEvents.docs.push(
    {
      _id: new ObjectId(),
      sessionId: "own-session",
      seq: 1,
      ts: new Date(),
      type: "done",
      payload: { summary: "own" },
    },
    {
      _id: new ObjectId(),
      sessionId: "foreign-session",
      seq: 1,
      ts: new Date(),
      type: "done",
      payload: { summary: "foreign secret" },
    },
  );
  const api = await startApi(fixture.store);
  try {
    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/ai/agent/own-session`)).status,
      200,
    );
    assert.equal(
      (
        await fetch(
          `${api.url}/api/v1/qa/ai/agent/own-session/events`,
        )
      ).status,
      200,
    );
    assert.equal(
      (await fetch(`${api.url}/api/v1/qa/ai/agent/foreign-session`)).status,
      404,
    );
    assert.equal(
      (
        await fetch(
          `${api.url}/api/v1/qa/ai/agent/foreign-session/events`,
        )
      ).status,
      404,
    );
  } finally {
    await api.close();
  }
});

/** Managed launches reject legacy platform matrices without launching a browser. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import { aiAgentRouter } from "../http/routes/aiAgent.js";
import type { HitlBroker } from "../hitl/broker.js";
import { LiveHub } from "../live/hub.js";
import type { AgentBrowserSessionRegistryLike } from "../llm/agentBrowserSession.js";
import {
  assertManagedPlatforms,
  managedPlatformsError,
} from "../runner/managedPlatforms.js";
import { Runner } from "../runner/runner.js";
import { ScheduleManager } from "../schedules/manager.js";
import type { Store } from "../store/mongo.js";
import type { ExecutionContext, RunDoc } from "../store/types.js";
import { readVerifiedTestPackInventory } from "../testPacks/inventory.js";
import type { Vault } from "../vault/vault.js";
import { FakeCollection } from "./fakeMongo.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const GUIDANCE = /platform.*browser profile|browser profile.*platform/i;
const context: ExecutionContext = {
  projectId: new ObjectId().toHexString(),
  targetId: "local",
  target: {
    id: "local",
    name: "Local fixture",
    env: "local",
    webUrl: "http://127.0.0.1:4567",
    riskClass: "safe",
  },
  packRefs: [
    { id: "generic-web", version: "1" },
    { id: "atlas-demo", version: "v1" },
  ],
  safetyMode: "safe",
};
const runnerOptions = {
  e2eDir: resolve(ROOT, "packages/e2e"),
  artifactsDir: "/tmp/qa-managed-platforms",
  retentionRuns: 10,
  testPackRoot: ROOT,
};
type EnqueueInput = Parameters<Runner["enqueue"]>[0];

async function exactAtlasSelection(): Promise<EnqueueInput["packSelection"]> {
  const { inventory } = await readVerifiedTestPackInventory({
    root: ROOT,
    id: "atlas-demo",
    version: "v1",
  });
  return {
    packId: "atlas-demo",
    packVersion: "v1",
    selection: { kind: "test", testId: inventory.tests[0]!.id },
  };
}

test("managed platform guard accepts absent/blank strings and explains every nonempty matrix", () => {
  for (const value of [undefined, "", " \t\n "]) {
    assert.equal(managedPlatformsError(value), null);
    assert.doesNotThrow(() => assertManagedPlatforms(value));
  }
  for (const value of [
    "desktop",
    "mobile",
    "desktop,mobile",
    " firefox ",
    ["desktop"],
    {},
    true,
    1,
    null,
  ]) {
    assert.match(managedPlatformsError(value)!, GUIDANCE);
    assert.throws(() => assertManagedPlatforms(value), GUIDANCE);
  }
});

test("Runner.enqueue rejects custom and exact Atlas matrices before reads or queue writes", async () => {
  const runs = new FakeCollection();
  const reads: string[] = [];
  const store = new Proxy(
    { runs },
    {
      get(_target, key) {
        reads.push(String(key));
        throw new Error(`unexpected store read: ${String(key)}`);
      },
    },
  ) as unknown as Store;
  const runner = new Runner(store, runnerOptions);
  (runner as unknown as { readCatalog(): Promise<never> }).readCatalog =
    async () => {
      reads.push("catalog");
      throw new Error("unexpected catalog read");
    };
  const selections = [
    { scenarios: ["custom.example"] },
    { packSelection: await exactAtlasSelection(), executionContext: context },
  ];
  for (const selection of selections) {
    for (const platforms of ["desktop", "mobile", " desktop,mobile "]) {
      await assert.rejects(
        runner.enqueue({
          env: "local",
          trigger: { type: "api" },
          ...selection,
          platforms,
        }),
        GUIDANCE,
      );
    }
  }
  assert.deepEqual(reads, []);
  assert.equal(runs.docs.length, 0);
});

test("blank platforms still queue custom and exact Atlas runs with their browser state", async () => {
  const runs = new FakeCollection();
  const customScenarios = new FakeCollection();
  await customScenarios.insertOne({
    id: "custom.example",
    projectId: context.projectId,
    title: "Example",
    archived: false,
    steps: [{ type: "open_page", path: "/" }],
  });
  let seq = 0;
  const runner = new Runner(
    {
      runs,
      customScenarios,
      nextRunSeq: async () => ++seq,
    } as unknown as Store,
    runnerOptions,
  );
  for (const selection of [
    { scenarios: ["custom.example"] },
    { packSelection: await exactAtlasSelection() },
  ]) {
    for (const platforms of [undefined, "", " \t\n "]) {
      const browserState = { engine: "firefox" as const, viewport: "1280x800" };
      const run = await runner.enqueue({
        env: "local",
        trigger: { type: "api" },
        executionContext: context,
        ...selection,
        platforms,
        browserProfile: "desktop-firefox",
        browserState,
      });
      assert.equal(run.status, "queued");
      assert.deepEqual(run.browserState, browserState);
      assert.equal(run.browserProfile, "desktop-firefox");
      assert.deepEqual(run.packSelection, selection.packSelection);
      assert.deepEqual(run.scenarios, selection.scenarios);
    }
  }
  assert.equal(runs.docs.length, 6);
});

test("claimed legacy matrices fail before session reads and preserve historical platforms", async () => {
  for (const executionContext of [context, undefined]) {
    const runs = new FakeCollection();
    const run = {
      _id: new ObjectId(),
      seq: 1,
      suite: "",
      env: "local",
      scenarios: ["custom.example"],
      platforms: " desktop,mobile ",
      status: "running",
      createdAt: new Date(),
      trigger: { type: "api" },
      ...(executionContext ? { executionContext } : {}),
    };
    runs.docs.push(run);
    const runner = new Runner({ runs } as unknown as Store, runnerOptions);
    let sessionReads = 0;
    const internal = runner as unknown as {
      resolveSessionState(): Promise<never>;
      executeRun(run: unknown): Promise<void>;
    };
    // Even a regression cannot get past this sentinel to a child process.
    internal.resolveSessionState = async () => {
      sessionReads++;
      throw new Error("session must not be read");
    };
    await internal.executeRun(run);
    const saved = await runs.findOne({ seq: 1 });
    assert.equal(sessionReads, 0);
    assert.equal(saved?.status, "error");
    assert.match(String(saved?.errorMessage), GUIDANCE);
    assert.equal(saved?.platforms, " desktop,mobile ");
    assert.ok(saved?.finishedAt instanceof Date);
  }
});

async function startApi() {
  const calls: EnqueueInput[] = [];
  const runs = new FakeCollection();
  const schedules = new FakeCollection();
  const scenarioGroups = new FakeCollection();
  const aiAgentSessions = new FakeCollection();
  const projects = new FakeCollection();
  projects.docs.push({
    _id: new ObjectId(context.projectId),
    isDefault: true,
    name: "Fixture",
    createdAt: new Date(),
    targets: [context.target],
    packRefs: context.packRefs,
  });
  const store = {
    runs,
    schedules,
    scenarioGroups,
    aiAgentSessions,
    projects,
    settings: new FakeCollection(),
    overrides: new FakeCollection(),
    aiAgentEvents: new FakeCollection(),
    customScenarios: new FakeCollection(),
  } as unknown as Store;
  const runner = {
    async enqueue(input: EnqueueInput) {
      calls.push(input);
      return { seq: calls.length, status: "queued" } as RunDoc;
    },
  } as Runner;
  let browserOpens = 0;
  let llmCalls = 0;
  const app = express();
  app.use(express.json());
  // Inject a browser sentinel so an accidentally accepted request remains local.
  app.use(
    "/api/v1/qa",
    aiAgentRouter({
      store,
      runner,
      catalogPath: "/nonexistent/catalog.json",
      webFetch: {
        isConfigured: () => false,
        fetchPage: async () => ({ error: "unused" }),
      },
      llm: {
        modelName: () => "fake",
        complete: async () => {
          llmCalls++;
          throw new Error("LLM must not be called");
        },
      },
      browserSessions: {
        open: async () => {
          browserOpens++;
          throw new Error("browser must not open");
        },
        get: () => undefined,
        close: async () => {},
      } as unknown as AgentBrowserSessionRegistryLike,
    }),
  );
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner,
      catalogPath: "/nonexistent/catalog.json",
      testPackRoot: ROOT,
      hitl: {} as HitlBroker,
      vault: {} as Vault,
      live: new LiveHub(),
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  return {
    calls,
    runs,
    schedules,
    scenarioGroups,
    aiAgentSessions,
    sideEffects: () => ({ browserOpens, llmCalls }),
    async request(path: string, method: string, body?: unknown) {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/qa${path}`,
        {
          method,
          headers: { "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function rejected(response: { status: number; body: { error?: unknown } }) {
  assert.equal(response.status, 400);
  assert.match(String(response.body.error), GUIDANCE);
}

test("API rejects new/repeated custom runs, exact Atlas runs, and agent starts before effects", async (t) => {
  const api = await startApi();
  t.after(api.close);
  const exact = await exactAtlasSelection();
  for (const platforms of ["desktop", "mobile", " desktop,mobile "]) {
    for (const [path, body] of [
      ["/runs", { env: "local", scenarios: ["custom.example"] }],
      [
        "/projects/active/test-packs/atlas-demo/runs",
        {
          env: "local",
          version: "v1",
          selection: exact!.selection,
        },
      ],
      ["/ai/agent", { env: "local", description: "Inspect fixture" }],
    ] as const) {
      rejected(await api.request(path, "POST", { ...body, platforms }));
    }
  }
  assert.equal(api.calls.length, 0);
  assert.equal(api.aiAgentSessions.docs.length, 0);
  assert.deepEqual(api.sideEffects(), { browserOpens: 0, llmCalls: 0 });

  // Historical values remain readable; Repeat submits them through POST /runs.
  await api.runs.insertOne({
    seq: 70,
    status: "passed",
    platforms: "desktop,mobile",
    env: "local",
  });
  const history = await api.request("/runs/70", "GET");
  assert.equal(history.status, 200);
  assert.equal(history.body.run.platforms, "desktop,mobile");
  rejected(
    await api.request("/runs", "POST", {
      env: "local",
      scenarios: ["custom.example"],
      platforms: history.body.run.platforms,
    }),
  );
  assert.equal(api.calls.length, 0);

  for (const platforms of [undefined, "", " \t\n "]) {
    const accepted = await api.request("/runs", "POST", {
      env: "local",
      scenarios: ["custom.example"],
      platforms,
      browserProfile: "phone",
      browserState: { device: "iPhone 15" },
    });
    assert.equal(accepted.status, 201);
  }
  assert.equal(api.calls.length, 3);
  assert.equal(api.calls[2]?.browserProfile, "phone");
  assert.deepEqual(api.calls[2]?.browserState, { device: "iPhone 15" });
});

test("schedule create/update rejects platforms instead of silently dropping the field", async (t) => {
  const api = await startApi();
  t.after(api.close);
  const schedule = {
    name: "Smoke",
    cron: "0 6 * * *",
    env: "local",
    scenarios: ["custom.example"],
  };
  rejected(
    await api.request("/schedules", "POST", {
      ...schedule,
      platforms: "desktop,mobile",
    }),
  );
  assert.equal(api.schedules.docs.length, 0);
  const created = await api.request("/schedules", "POST", {
    ...schedule,
    platforms: " \t ",
  });
  assert.equal(created.status, 201);
  const original = structuredClone(api.schedules.docs[0]);
  rejected(
    await api.request(`/schedules/${created.body.schedule._id}`, "PUT", {
      platforms: "mobile",
    }),
  );
  assert.deepEqual(structuredClone(api.schedules.docs[0]), original);
});

test("group defaults and late stored platform overrides reject the entire fan-out atomically", async (t) => {
  const api = await startApi();
  t.after(api.close);
  await api.scenarioGroups.insertOne({
    name: "smoke",
    scenarioIds: ["custom.first", "custom.second"],
    overrides: { "custom.first": { env: "local" } },
  });
  rejected(
    await api.request("/groups/smoke/run", "POST", {
      env: "local",
      platforms: "desktop,mobile",
    }),
  );
  assert.equal(api.calls.length, 0);
  await api.scenarioGroups.updateOne(
    { name: "smoke" },
    {
      $set: {
        overrides: { "custom.second": { platforms: "mobile" } },
      },
    },
  );
  rejected(await api.request("/groups/smoke/run", "POST", { env: "local" }));
  assert.equal(
    api.calls.length,
    0,
    "the valid first group must not queue before the invalid second group is checked",
  );
  assert.equal(
    (
      api.scenarioGroups.docs[0]?.overrides as Record<
        string,
        { platforms: string }
      >
    )["custom.second"]?.platforms,
    "mobile",
  );
});

test("legacy saved schedule matrices cannot silently become ordinary cron runs", async () => {
  const schedules = new FakeCollection();
  await schedules.insertOne({
    name: "Old matrix",
    cron: "0 6 * * *",
    env: "local",
    scenarios: ["custom.example"],
    platforms: "desktop,mobile",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const callbacks: Array<() => void | Promise<void>> = [];
  let enqueueCalls = 0;
  const manager = new ScheduleManager({
    store: { schedules } as unknown as Store,
    runner: {
      enqueue: async () => {
        enqueueCalls++;
        return { seq: 1 } as RunDoc;
      },
    },
    cron: {
      validate: () => true,
      schedule: (_expression, callback) => {
        callbacks.push(callback);
        return { stop() {} };
      },
    },
  });
  assert.equal(await manager.loadAll(), 1);
  await callbacks[0]!();
  assert.equal(enqueueCalls, 0);
  assert.equal(schedules.docs[0]?.platforms, "desktop,mobile");
  assert.equal(schedules.docs[0]?.lastRunSeq, undefined);
  assert.equal(schedules.docs[0]?.lastRunAt, undefined);
  manager.stopAll();
});

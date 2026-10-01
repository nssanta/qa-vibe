/**
 * Immutable pack execution: project-scoped inventory and exact runner selection.
 *
 * These tests use the checked-in Atlas inventory; no external target or
 * Playwright process is touched.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import {
  Runner as RunnerClass,
  collapseToLiveStage,
} from "../runner/runner.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { readVerifiedTestPackInventory } from "../testPacks/inventory.js";
import {
  packSelectionStages,
  packSelectionLocation,
  recommendedExcludedTestIds,
} from "../runner/packSelection.js";
import { FakeCollection } from "./fakeMongo.js";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const ATLAS_V1 = "v1";

async function atlasInventory() {
  return readVerifiedTestPackInventory({
    root: REPO_ROOT,
    id: "atlas-demo",
    version: ATLAS_V1,
  });
}

test("packSelectionStages: all/project/file/test are resolved from inventory without grep", async () => {
  const { inventory } = await atlasInventory();
  assert.equal(inventory.totals.tests, 3);
  assert.equal(inventory.totals.files, 1);
  assert.equal(inventory.totals.projects, 1);

  const all = packSelectionStages({ kind: "all" }, inventory);
  assert.equal(all.length, 1);
  const projects = all.flatMap((stage) =>
    stage.args
      .filter((arg) => arg.startsWith("--project="))
      .map((arg) => arg.slice("--project=".length)),
  );
  assert.deepEqual(
    projects.sort(),
    inventory.projects.map((item) => item.id).sort(),
  );
  assert.ok(all.every((stage) => !stage.args.includes("--grep")));

  const one = inventory.tests.find((item) => item.project === "atlas")!;
  const testStage = packSelectionStages(
    { kind: "test", testId: one.id },
    inventory,
  );
  assert.deepEqual(testStage, [
    {
      args: [
        packSelectionLocation(one.file, one.line, one.column),
        `--project=${one.project}`,
      ],
      workers: 1,
    },
  ]);

  const fileStage = packSelectionStages(
    { kind: "file", file: one.file },
    inventory,
  );
  assert.ok(fileStage.length >= 1);
  assert.ok(
    fileStage.every(
      (stage) => stage.args[0] === packSelectionLocation(one.file),
    ),
  );

  // A file can be listed under more than one Playwright project. The branch
  // action in the panel must not accidentally start all of them; only old
  // queued selections without `project` keep that compatibility behaviour.
  const shared = inventory.tests[0]!;
  const multiProjectInventory = {
    ...inventory,
    projects: [
      ...inventory.projects,
      { id: "authenticated", tests: 1, files: 1 },
    ],
    tests: [
      ...inventory.tests,
      { ...shared, id: `${shared.id}-authenticated`, project: "authenticated" },
    ],
  };
  const scopedFileStage = packSelectionStages(
    {
      kind: "file",
      file: shared.file,
      project: shared.project,
    },
    multiProjectInventory,
  );
  assert.deepEqual(scopedFileStage, [
    {
      args: [packSelectionLocation(shared.file), `--project=${shared.project}`],
      workers: 1,
    },
  ]);
  assert.throws(
    () => packSelectionStages({ kind: "project", project: "daily" }, inventory),
    /отсутствует в immutable inventory/,
  );
});

test("packSelectionStages: recommended excludes only explicit immutable coordinates", async () => {
  const { inventory } = await atlasInventory();
  const excluded = recommendedExcludedTestIds(inventory, [
    { sourcePath: inventory.tests[0]!.file, line: inventory.tests[0]!.line },
  ]);
  assert.equal(excluded.length, 1);
  const stages = packSelectionStages({ kind: "recommended" }, inventory, {
    excludeTestIds: excluded,
  });
  const selectedLocations = stages.flatMap((stage) =>
    stage.args.filter((arg) => !arg.startsWith("--project=")),
  );
  assert.equal(selectedLocations.length, 2);
  for (const id of excluded) {
    const test = inventory.tests.find((item) => item.id === id)!;
    assert.ok(
      !selectedLocations.includes(
        packSelectionLocation(test.file, test.line, test.column),
      ),
    );
  }
});

test("Runner exact pack selection uses a generic source runtime", async () => {
  const { inventory } = await atlasInventory();
  const selected = inventory.tests.find((item) => item.project === "atlas")!;
  const runner = new RunnerClass({} as Store, {
    e2eDir: resolve(REPO_ROOT, "packages/e2e"),
    artifactsDir: "/tmp/qa-pack-selection-test",
    retentionRuns: 1,
    testPackRoot: REPO_ROOT,
  });
  const stages = await (
    runner as unknown as {
      resolveImmutablePackSelection(input: {
        packId: string;
        packVersion: string;
        selection: { kind: "test"; testId: string };
      }): Promise<Array<{ runtime?: string; source?: unknown }>>;
    }
  ).resolveImmutablePackSelection({
    packId: "atlas-demo",
    packVersion: ATLAS_V1,
    selection: { kind: "test", testId: selected.id },
  });

  assert.equal(stages.length, 1);
  assert.equal(stages[0]?.runtime, "source");
  assert.deepEqual(stages[0]?.source, {
    id: "atlas-demo",
    version: ATLAS_V1,
  });
});

function makeStore(): Store {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "Current Atlas",
    isDefault: true,
    createdAt: new Date(),
    targets: [],
    packRefs: [
      { id: "generic-web", version: "1" },
      { id: "atlas-demo", version: ATLAS_V1 },
    ],
  });
  // Test double stores Mongo ids as ObjectId by default; the real singleton
  // intentionally uses the string key "active".
  settings.docs.push({
    _id: "active",
    projectId: projectId.toHexString(),
  } as never);
  return {
    projects,
    settings,
    overrides: new FakeCollection(),
  } as unknown as Store;
}

async function startApi(): Promise<{
  url: string;
  calls: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const calls: Array<Record<string, unknown>> = [];
  const runner = {
    async enqueue(input: Record<string, unknown>) {
      calls.push(input);
      return { seq: 41, status: "queued" };
    },
  } as unknown as Runner;
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store: makeStore(),
      runner,
      catalogPath: "/nonexistent/catalog.json",
      testPackRoot: REPO_ROOT,
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live: new LiveHub(),
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

test("active-project pack API exposes only enabled inventory and queues exact test", async () => {
  const { inventory } = await atlasInventory();
  const api = await startApi();
  try {
    const templateOnly = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/generic-web/inventory?version=1`,
    );
    assert.equal(templateOnly.status, 200);
    assert.deepEqual(await templateOnly.json(), {
      kind: "templates",
      projectId: (
        await (await fetch(`${api.url}/api/v1/qa/projects/active`)).json()
      ).project._id,
      ref: { id: "generic-web", version: "1" },
      pack: {
        id: "generic-web",
        version: "1",
        title: "Universal web tests",
      },
    });

    const view = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/atlas-demo/inventory?version=${ATLAS_V1}`,
    );
    assert.equal(view.status, 200);
    const viewBody = (await view.json()) as {
      kind: "runnable";
      projectId: string;
      ref: { id: string; version: string };
      pack: {
        knownProductGaps: Array<{ sourcePath: string; line: number }>;
        heavyFixtures: Array<{ sourcePath: string; line: number }>;
      };
      inventory: { totals: { tests: number } };
    };
    assert.equal(viewBody.kind, "runnable");
    assert.ok(viewBody.projectId);
    assert.deepEqual(viewBody.ref, { id: "atlas-demo", version: ATLAS_V1 });
    assert.equal(viewBody.inventory.totals.tests, 3);
    assert.deepEqual(
      viewBody.pack.knownProductGaps.map((gap) => gap.line),
      [],
    );
    assert.deepEqual(
      viewBody.pack.heavyFixtures.map((fixture) => fixture.line),
      [],
    );

    const selected = inventory.tests.find((item) => item.project === "atlas")!;
    const queued = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/atlas-demo/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: ATLAS_V1,
          env: "dev",
          selection: { kind: "test", testId: selected.id },
        }),
      },
    );
    assert.equal(queued.status, 201);
    assert.deepEqual(api.calls[0]?.packSelection, {
      packId: "atlas-demo",
      packVersion: ATLAS_V1,
      selection: { kind: "test", testId: selected.id },
    });
    assert.equal(api.calls[0]?.suite, undefined);
    assert.equal(api.calls[0]?.scenarios, undefined);

    const shared = inventory.tests[0]!;
    const scopedFile = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/atlas-demo/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: ATLAS_V1,
          env: "dev",
          selection: {
            kind: "file",
            file: shared.file,
            project: shared.project,
          },
        }),
      },
    );
    assert.equal(scopedFile.status, 201);
    assert.deepEqual(api.calls[1]?.packSelection, {
      packId: "atlas-demo",
      packVersion: ATLAS_V1,
      selection: {
        kind: "file",
        file: shared.file,
        project: shared.project,
      },
    });

    const recommended = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/atlas-demo/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: ATLAS_V1,
          env: "dev",
          selection: { kind: "recommended" },
        }),
      },
    );
    assert.equal(recommended.status, 201);
    assert.deepEqual(api.calls[2]?.packSelection, {
      packId: "atlas-demo",
      packVersion: ATLAS_V1,
      selection: { kind: "recommended" },
    });

    const legacy = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/atlas-demo/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: ATLAS_V1,
          env: "dev",
          suite: "daily",
          selection: { kind: "all" },
        }),
      },
    );
    assert.equal(legacy.status, 400);

    const legacyRunsRoute = await fetch(`${api.url}/api/v1/qa/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ suite: "daily", env: "dev" }),
    });
    assert.equal(legacyRunsRoute.status, 422);

    const legacyAllRoute = await fetch(`${api.url}/api/v1/qa/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ suite: "all", env: "dev" }),
    });
    assert.equal(legacyAllRoute.status, 422);

    const disabled = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/not-enabled/inventory`,
    );
    assert.equal(disabled.status, 404);
  } finally {
    await api.close();
  }
});

test("Runner.enqueue stores only a verified immutable selection, not a legacy suite", async () => {
  const { inventory } = await atlasInventory();
  const runs = new FakeCollection();
  const runner = new RunnerClass(
    {
      runs,
      nextRunSeq: async () => 77,
    } as unknown as Store,
    {
      e2eDir: resolve(REPO_ROOT, "packages/e2e"),
      artifactsDir: "/tmp/qa-pack-selection-test",
      retentionRuns: 1,
      testPackRoot: REPO_ROOT,
    },
  );
  const selected = inventory.tests.find((item) => item.project === "atlas")!;
  const executionContext = {
    projectId: "project-a",
    targetId: "target-dev",
    target: {
      id: "target-dev",
      name: "Development",
      env: "dev",
      webUrl: "https://example.test",
      riskClass: "safe" as const,
    },
    packRefs: [
      { id: "generic-web", version: "1" },
      { id: "atlas-demo", version: ATLAS_V1 },
    ],
    safetyMode: "safe" as const,
  };
  const run = await runner.enqueue({
    env: "dev",
    trigger: { type: "api" },
    executionContext,
    packSelection: {
      packId: "atlas-demo",
      packVersion: ATLAS_V1,
      selection: { kind: "test", testId: selected.id },
    },
  });
  assert.equal(run.suite, "");
  assert.deepEqual(
    (run as typeof run & { packSelection?: unknown }).packSelection,
    {
      packId: "atlas-demo",
      packVersion: ATLAS_V1,
      selection: { kind: "test", testId: selected.id },
    },
  );
  await assert.rejects(
    runner.enqueue({
      env: "dev",
      suite: "daily",
      trigger: { type: "api" },
      executionContext,
      packSelection: {
        packId: "atlas-demo",
        packVersion: ATLAS_V1,
        selection: { kind: "all" },
      },
    }),
    /нельзя смешивать с suite/,
  );
});

test("unavailable pack references fail closed before any saved session is read", async () => {
  const runs = new FakeCollection();
  const run = {
    _id: new ObjectId(),
    seq: 88,
    suite: "all",
    env: "local",
    status: "running",
    createdAt: new Date(),
    trigger: { type: "api" },
    executionContext: {
      projectId: "old-project",
      targetId: "old-target",
      safetyMode: "safe",
      target: {
        id: "old-target",
        name: "Retired",
        env: "local",
        webUrl: "https://retired.example.test",
        riskClass: "safe",
      },
      packRefs: [{ id: "retired-pack", version: "old-version" }],
    },
  };
  runs.docs.push(run);
  let sessionReads = 0;
  const runner = new RunnerClass(
    { runs, runEvents: new FakeCollection() } as unknown as Store,
    {
      e2eDir: resolve(REPO_ROOT, "packages/e2e"),
      artifactsDir: "/tmp/qa-retired-pack-test",
      retentionRuns: 1,
    },
  );
  const internal = runner as unknown as {
    resolveSessionState: () => Promise<never>;
    executeRun: (run: unknown) => Promise<void>;
  };
  internal.resolveSessionState = async () => {
    sessionReads++;
    throw new Error("session must not be read");
  };
  await internal.executeRun(run);
  assert.equal(sessionReads, 0);
  assert.equal(runs.docs[0]?.status, "error");
  assert.match(String(runs.docs[0]?.errorMessage), /retired-pack/);
  assert.equal(runs.docs[0]?.executionContext, run.executionContext);
});

test("unscoped historical runs require explicit recapture instead of selecting the demo", async () => {
  const runs = new FakeCollection();
  const run = {
    _id: new ObjectId(),
    seq: 89,
    suite: "all",
    env: "local",
    status: "running",
    createdAt: new Date(),
  };
  runs.docs.push(run);
  let sessionReads = 0;
  const runner = new RunnerClass(
    { runs, runEvents: new FakeCollection() } as unknown as Store,
    {
      e2eDir: resolve(REPO_ROOT, "packages/e2e"),
      artifactsDir: "/tmp/qa-unscoped-pack-test",
      retentionRuns: 1,
    },
  );
  const internal = runner as unknown as {
    resolveSessionState: () => Promise<never>;
    executeRun: (run: unknown) => Promise<void>;
  };
  internal.resolveSessionState = async () => {
    sessionReads++;
    throw new Error("session must not be read");
  };
  await internal.executeRun(run);
  assert.equal(sessionReads, 0);
  assert.equal(runs.docs[0]?.status, "error");
  assert.match(String(runs.docs[0]?.errorMessage), /execution context/);
});

test("live imported-pack selection retains its exact project and rejects ambiguous merged stages", () => {
  const stage = {
    runtime: "source" as const,
    source: { id: "atlas-demo", version: "v1" },
    args: ["tests/shared.spec.ts:12:1", "--project=atlas"],
    workers: 1,
  };
  assert.deepEqual(collapseToLiveStage([stage]), stage);
  assert.throws(
    () =>
      collapseToLiveStage([
        stage,
        { ...stage, args: ["tests/shared.spec.ts:12:1", "--project=other"] },
      ]),
    /different imported-pack project selections/,
  );
});

test("immutable selection preserves exact source-relative files outside the tests directory", async () => {
  const { inventory } = await atlasInventory();
  const one = { ...inventory.tests[0]!, file: "e2e/nested/smoke.spec.ts" };
  const varied = { ...inventory, tests: [one] };
  assert.deepEqual(
    packSelectionStages({ kind: "test", testId: one.id }, varied),
    [
      {
        args: [
          packSelectionLocation(one.file, one.line, one.column),
          `--project=${one.project}`,
        ],
        workers: 1,
      },
    ],
  );
  assert.deepEqual(
    packSelectionStages(
      { kind: "file", file: one.file, project: one.project },
      varied,
    ),
    [
      {
        args: [packSelectionLocation(one.file), `--project=${one.project}`],
        workers: 1,
      },
    ],
  );
});

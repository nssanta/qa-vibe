/**
 * Immutable pack execution: project-scoped inventory and exact runner selection.
 *
 * These tests use the checked-in v21 inventory; no external target or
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
import { Runner as RunnerClass } from "../runner/runner.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { readVerifiedTestPackInventory } from "../testPacks/inventory.js";
import {
  packSelectionStages,
  recommendedExcludedTestIds,
} from "../runner/packSelection.js";
import { FakeCollection } from "./fakeMongo.js";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const MARACUYA_V21 = "2026-08-04-full-v21";

async function v21Inventory() {
  return readVerifiedTestPackInventory({
    root: REPO_ROOT,
    id: "maracuya",
    version: MARACUYA_V21,
  });
}

test("packSelectionStages: all/project/file/test are resolved from inventory without grep", async () => {
  const { inventory } = await v21Inventory();
  assert.equal(inventory.totals.tests, 229);
  assert.equal(inventory.totals.files, 92);
  assert.equal(inventory.totals.projects, 9);

  const all = packSelectionStages({ kind: "all" }, inventory);
  assert.equal(all.length, 2);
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

  const one = inventory.tests.find((item) => item.project === "web-guest")!;
  const testStage = packSelectionStages(
    { kind: "test", testId: one.id },
    inventory,
  );
  assert.deepEqual(testStage, [
    {
      args: [
        `${one.file}:${one.line}:${one.column}`,
        `--project=${one.project}`,
      ],
      workers: 4,
    },
  ]);

  const fileStage = packSelectionStages(
    { kind: "file", file: one.file },
    inventory,
  );
  assert.ok(fileStage.length >= 1);
  assert.ok(fileStage.every((stage) => stage.args[0] === one.file));

  // A file can be listed under more than one Playwright project. The branch
  // action in the panel must not accidentally start all of them; only old
  // queued selections without `project` keep that compatibility behaviour.
  const shared = inventory.tests.find((candidate) =>
    inventory.tests.some(
      (other) =>
        other.file === candidate.file && other.project !== candidate.project,
    ),
  );
  assert.ok(shared, "v21 fixture must contain a file shared by projects");
  const scopedFileStage = packSelectionStages(
    {
      kind: "file",
      file: shared.file,
      project: shared.project,
    },
    inventory,
  );
  assert.deepEqual(scopedFileStage, [
    {
      args: [shared.file, `--project=${shared.project}`],
      workers: /^(web-auth|web-(free|air|plus|pro))$/.test(shared.project)
        ? 1
        : 4,
    },
  ]);
  assert.throws(
    () => packSelectionStages({ kind: "project", project: "daily" }, inventory),
    /отсутствует в immutable inventory/,
  );
});

test("packSelectionStages: recommended is exactly 224 tests, excluding tracked gaps and 101 MiB fixture", async () => {
  const { inventory } = await v21Inventory();
  const excluded = recommendedExcludedTestIds(inventory, [
    {
      sourcePath: "tests/web/auth/chat-ops/edit-own-message.spec.ts",
      line: 73,
    },
    {
      sourcePath: "tests/web/auth/chat-ops/regenerate-after-delete.spec.ts",
      line: 74,
    },
    { sourcePath: "tests/web/auth/chat-list/chat-delete.spec.ts", line: 184 },
    { sourcePath: "tests/web/auth/chat-ops/new-chat-focus.spec.ts", line: 34 },
    {
      sourcePath: "tests/web/auth/folders/folder-upload-limits.spec.ts",
      line: 113,
    },
  ]);
  assert.equal(excluded.length, 5);
  const stages = packSelectionStages({ kind: "recommended" }, inventory, {
    excludeTestIds: excluded,
  });
  const selectedLocations = stages.flatMap((stage) =>
    stage.args.filter((arg) => !arg.startsWith("--project=")),
  );
  assert.equal(selectedLocations.length, 224);
  for (const id of excluded) {
    const test = inventory.tests.find((item) => item.id === id)!;
    assert.ok(
      !selectedLocations.includes(`${test.file}:${test.line}:${test.column}`),
    );
  }
});

test("Runner exact pack selection uses a generic source runtime", async () => {
  const { inventory } = await v21Inventory();
  const selected = inventory.tests.find(
    (item) => item.project === "web-guest",
  )!;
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
    packId: "maracuya",
    packVersion: MARACUYA_V21,
    selection: { kind: "test", testId: selected.id },
  });

  assert.equal(stages.length, 1);
  assert.equal(stages[0]?.runtime, "source");
  assert.deepEqual(stages[0]?.source, {
    id: "maracuya",
    version: MARACUYA_V21,
  });
});

function makeStore(): Store {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "Current Maracuya",
    isDefault: true,
    createdAt: new Date(),
    targets: [],
    packRefs: [
      { id: "generic-web", version: "1" },
      { id: "maracuya", version: MARACUYA_V21 },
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
  const { inventory } = await v21Inventory();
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
        title: "Универсальные web-тесты",
      },
    });

    const view = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/maracuya/inventory?version=${MARACUYA_V21}`,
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
    assert.deepEqual(viewBody.ref, { id: "maracuya", version: MARACUYA_V21 });
    assert.equal(viewBody.inventory.totals.tests, 229);
    assert.deepEqual(
      viewBody.pack.knownProductGaps.map((gap) => gap.line),
      [73, 74, 184, 34],
    );
    assert.deepEqual(
      viewBody.pack.heavyFixtures.map((fixture) => fixture.line),
      [113],
    );

    const selected = inventory.tests.find(
      (item) => item.project === "web-guest",
    )!;
    const queued = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/maracuya/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: MARACUYA_V21,
          env: "dev",
          selection: { kind: "test", testId: selected.id },
        }),
      },
    );
    assert.equal(queued.status, 201);
    assert.deepEqual(api.calls[0]?.packSelection, {
      packId: "maracuya",
      packVersion: MARACUYA_V21,
      selection: { kind: "test", testId: selected.id },
    });
    assert.equal(api.calls[0]?.suite, undefined);
    assert.equal(api.calls[0]?.scenarios, undefined);

    const shared = inventory.tests.find((candidate) =>
      inventory.tests.some(
        (other) =>
          other.file === candidate.file && other.project !== candidate.project,
      ),
    );
    assert.ok(shared, "v21 fixture must contain a file shared by projects");
    const scopedFile = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/maracuya/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: MARACUYA_V21,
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
      packId: "maracuya",
      packVersion: MARACUYA_V21,
      selection: {
        kind: "file",
        file: shared.file,
        project: shared.project,
      },
    });

    const recommended = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/maracuya/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: MARACUYA_V21,
          env: "dev",
          selection: { kind: "recommended" },
        }),
      },
    );
    assert.equal(recommended.status, 201);
    assert.deepEqual(api.calls[2]?.packSelection, {
      packId: "maracuya",
      packVersion: MARACUYA_V21,
      selection: { kind: "recommended" },
    });

    const legacy = await fetch(
      `${api.url}/api/v1/qa/projects/active/test-packs/maracuya/runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: MARACUYA_V21,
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
  const { inventory } = await v21Inventory();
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
  const selected = inventory.tests.find(
    (item) => item.project === "web-guest",
  )!;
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
      { id: "maracuya", version: MARACUYA_V21 },
    ],
    safetyMode: "safe" as const,
  };
  const run = await runner.enqueue({
    env: "dev",
    trigger: { type: "api" },
    executionContext,
    packSelection: {
      packId: "maracuya",
      packVersion: MARACUYA_V21,
      selection: { kind: "test", testId: selected.id },
    },
  });
  assert.equal(run.suite, "");
  assert.deepEqual(
    (run as typeof run & { packSelection?: unknown }).packSelection,
    {
      packId: "maracuya",
      packVersion: MARACUYA_V21,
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
        packId: "maracuya",
        packVersion: MARACUYA_V21,
        selection: { kind: "all" },
      },
    }),
    /нельзя смешивать с suite/,
  );
});

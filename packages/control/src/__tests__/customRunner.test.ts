/** Юнит-тесты раннера: классификация custom-сценариев и медиа-артефактов. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import {
  scenarioStages,
  extractAttachments,
  buildCustomStage,
  collapseToLiveStage,
  CUSTOM_SCENARIOS_SPEC,
  CUSTOM_AUTH_PROJECT,
} from "../runner/runner.js";

const catalog = {
  scenarios: [
    {
      id: "web.smoke",
      kind: "auto",
      sourceFile: "tests/web/smoke.spec.ts",
      suites: ["daily"],
    },
    {
      id: "manual.ios",
      kind: "manual",
      suites: ["manual"],
    },
  ],
  suites: {},
};

test("scenarioStages: custom.* уходят в customIds, а не в файлы/unknown", () => {
  const r = scenarioStages(
    ["web.smoke", "custom.demo", "custom.chat", "nope"],
    catalog,
  );
  assert.deepEqual(r.customIds, ["custom.demo", "custom.chat"]);
  assert.deepEqual(r.unknownIds, ["nope"]);
  // web.smoke → гостевая стадия с файлом.
  assert.equal(r.stages.length, 1);
  assert.ok(r.stages[0]?.args.includes("tests/web/smoke.spec.ts"));
});

test("scenarioStages: только custom → стадий из каталога нет (их добавит claimAndRun)", () => {
  const r = scenarioStages(["custom.a"], catalog);
  assert.deepEqual(r.customIds, ["custom.a"]);
  assert.equal(r.stages.length, 0);
  assert.equal(r.unknownIds.length, 0);
});

test("CUSTOM_SCENARIOS_SPEC указывает на generic-спеку кастомных сценариев", () => {
  assert.equal(
    CUSTOM_SCENARIOS_SPEC,
    "tests/web/custom/custom-scenarios.spec.ts",
  );
});

test("buildCustomStage: гоняет спеку в проекте custom-auth под переданным storageState", () => {
  const stage = buildCustomStage("/tmp/custom.json", "/e2e/.auth/user.json");
  assert.equal(stage.workers, 1);
  assert.ok(stage.args.includes(CUSTOM_SCENARIOS_SPEC));
  assert.ok(stage.args.includes(`--project=${CUSTOM_AUTH_PROJECT}`));
  assert.equal(stage.env?.QA_CUSTOM_SCENARIOS_FILE, "/tmp/custom.json");
  assert.equal(stage.env?.QA_CUSTOM_STORAGE_STATE, "/e2e/.auth/user.json");
});

test("buildCustomStage: передаёт E2E только манифест выбранных test-assets", () => {
  const stage = buildCustomStage(
    "/tmp/custom.json",
    "/e2e/.auth/user.json",
    "/artifacts/run-1/test-assets.json",
    "/test-assets",
  );
  assert.equal(
    stage.env?.QA_TEST_ASSETS_MANIFEST,
    "/artifacts/run-1/test-assets.json",
  );
  assert.equal(stage.env?.QA_TEST_ASSETS_ROOT, "/test-assets");
});

test("buildCustomStage + collapseToLiveStage: в live срезается --project, env и файл сохраняются", () => {
  const collapsed = collapseToLiveStage([
    buildCustomStage("/tmp/custom.json", "/e2e/.auth/user.json"),
  ]);
  assert.equal(collapsed.workers, 1);
  // --project срезан (мешался бы с файловым аргументом); спека всё равно
  // резолвится ровно в custom-auth по testDir.
  assert.deepEqual(collapsed.args, [CUSTOM_SCENARIOS_SPEC]);
  assert.equal(collapsed.env?.QA_CUSTOM_SCENARIOS_FILE, "/tmp/custom.json");
  assert.equal(collapsed.env?.QA_CUSTOM_STORAGE_STATE, "/e2e/.auth/user.json");
});

test("extractAttachments: классифицирует video/screenshot/trace и релятивизирует путь", () => {
  const root = "/artifacts";
  const atts = [
    {
      name: "video",
      contentType: "video/webm",
      path: join(root, "run-5/test-results-1/t/video.webm"),
    },
    {
      name: "screenshot",
      contentType: "image/png",
      path: join(root, "run-5/test-results-1/t/test-failed-1.png"),
    },
    {
      name: "trace",
      contentType: "application/zip",
      path: join(root, "run-5/test-results-1/t/trace.zip"),
    },
  ];
  const out = extractAttachments(atts, root);
  assert.equal(out.length, 3);
  const byKind = Object.fromEntries(out.map((a) => [a.kind, a.path]));
  assert.equal(byKind.video, "run-5/test-results-1/t/video.webm");
  assert.equal(byKind.screenshot, "run-5/test-results-1/t/test-failed-1.png");
  assert.equal(byKind.trace, "run-5/test-results-1/t/trace.zip");
});

test("extractAttachments: без path и вне artifactsRoot — отбрасывает", () => {
  const root = "/artifacts";
  const out = extractAttachments(
    [
      { name: "video", contentType: "video/webm" }, // без path
      {
        name: "video",
        contentType: "video/webm",
        path: "/tmp/elsewhere/video.webm", // вне root
      },
      { name: "note", contentType: "text/plain", path: "/artifacts/x.txt" }, // не медиа
    ],
    root,
  );
  assert.deepEqual(out, []);
});

test("custom project environment labels map to supported profiles without weakening live safety", async () => {
  const { executionProfile } = await import("../runner/executionProfile.js");
  const run = {
    env: "staging",
    executionContext: {
      projectId: "fixture-project",
      targetId: "fixture-target",
      target: {
        id: "fixture-target",
        name: "Staging",
        env: "staging",
        webUrl: "http://127.0.0.1:4567",
        riskClass: "safe" as const,
      },
      packRefs: [{ id: "generic-web", version: "1" }],
      safetyMode: "safe" as const,
    },
  };
  assert.equal(run.env, "staging");
  assert.equal(executionProfile(run), "local");
  assert.equal(run.executionContext.target.webUrl, "http://127.0.0.1:4567");
  const live = {
    ...run,
    executionContext: {
      ...run.executionContext,
      target: { ...run.executionContext.target, riskClass: "live" as const },
    },
  };
  assert.equal(executionProfile(live), "prod");
  assert.equal(
    executionProfile({ env: "dev", executionContext: live.executionContext }),
    "prod",
  );
  assert.throws(() => executionProfile({ env: "staging" }), /target snapshot/);
});

test("anonymous custom runs honor the isolated auth directory and never fall back to checkout sessions", async () => {
  const { Runner } = await import("../runner/runner.js");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "qa-guest-state-"));
  const previous = process.env.QA_AUTH_DIR;
  try {
    const e2eDir = join(root, "e2e");
    const isolated = join(root, "isolated-auth");
    await mkdir(join(e2eDir, ".auth"), { recursive: true });
    await mkdir(isolated);
    await writeFile(
      join(e2eDir, ".auth", "guest.json"),
      "polluted-checkout-state",
    );
    process.env.QA_AUTH_DIR = isolated;
    const runner = new Runner({} as never, {
      e2eDir,
      artifactsDir: root,
      retentionRuns: 1,
    });
    const guestState = () =>
      (
        runner as unknown as {
          resolveGuestStorageState(): Promise<{
            path: string | null;
            authed: boolean;
          }>;
        }
      ).resolveGuestStorageState();
    assert.deepEqual(await guestState(), { path: null, authed: false });
    await writeFile(
      join(isolated, "guest.json"),
      '{"cookies":[],"origins":[]}',
    );
    assert.deepEqual(await guestState(), {
      path: join(isolated, "guest.json"),
      authed: false,
    });
  } finally {
    if (previous === undefined) delete process.env.QA_AUTH_DIR;
    else process.env.QA_AUTH_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("queued custom scenarios execute captured title/steps after current content is edited or archived", async () => {
  const { Runner } = await import("../runner/runner.js");
  const { resolveRunCustomScenarios } =
    await import("../runner/customScenarioSnapshot.js");
  const { FakeCollection } = await import("./fakeMongo.js");
  const customScenarios = new FakeCollection();
  const runs = new FakeCollection();
  const original = {
    id: "custom.captured",
    title: "Captured title",
    archived: false,
    steps: [{ type: "open_page", path: "/original" }],
  };
  await customScenarios.insertOne(original);
  const store = {
    customScenarios,
    runs,
    nextRunSeq: async () => 1,
  } as unknown as import("../store/mongo.js").Store;
  const runner = new Runner(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 1,
  });
  const run = await runner.enqueue({
    scenarios: [original.id],
    env: "local",
    trigger: { type: "api" },
  });
  await customScenarios.updateOne(
    { id: original.id },
    {
      $set: {
        title: "Replaced",
        steps: [{ type: "open_page", path: "/replaced" }],
        archived: true,
      },
    },
  );
  assert.deepEqual(await resolveRunCustomScenarios(store, run, [original.id]), [
    {
      id: original.id,
      title: "Captured title",
      steps: [{ type: "open_page", path: "/original" }],
    },
  ]);
  await customScenarios.deleteMany({});
  assert.equal(
    (await resolveRunCustomScenarios(store, run, [original.id]))[0]?.title,
    "Captured title",
  );
  await assert.rejects(
    () => resolveRunCustomScenarios(store, run, ["custom.missing"]),
    /снимке прогона/,
  );
  const corrupt = {
    ...run,
    snapshot: {
      ...run.snapshot!,
      scenarios: [{ id: original.id, title: "Broken", steps: [] }],
    },
  };
  await assert.rejects(
    () => resolveRunCustomScenarios(store, corrupt, [original.id]),
    /повреждён/,
  );
  const legacy = { ...run };
  delete legacy.snapshot;
  await customScenarios.insertOne(original);
  assert.equal(
    (await resolveRunCustomScenarios(store, legacy, [original.id]))[0]?.title,
    "Captured title",
  );
});

test("generic custom stages suppress product setup and explicitly override inherited account state", () => {
  const stage = buildCustomStage("/tmp/scenarios.json", null);
  const env: Record<string, string> = {
    QA_CUSTOM_STORAGE_STATE: "/checkout/.auth/user.json",
    QA_CUSTOM_AUTH_MODE: "login",
    QA_LOAD_ENV: "1",
    ...stage.env,
  };
  assert.equal(env.QA_CUSTOM_ONLY, "1");
  assert.equal(env.QA_LOAD_ENV, "0");
  assert.equal(env.QA_CUSTOM_STORAGE_STATE, "");
  assert.equal(env.QA_CUSTOM_AUTH_MODE, "guest");
  assert.ok(stage.args.includes("--project=custom-guest"));
  const guestWithOldCapture = buildCustomStage(
    "/tmp/scenarios.json",
    "/checkout/.auth/guest.json",
    undefined,
    undefined,
    "guest",
  );
  assert.equal(guestWithOldCapture.env?.QA_CUSTOM_STORAGE_STATE, "");
  assert.equal(guestWithOldCapture.env?.QA_CUSTOM_AUTH_MODE, "guest");
  const vault = buildCustomStage(
    "/tmp/scenarios.json",
    "/tmp/vault-random-name.json",
    undefined,
    undefined,
    "login",
  );
  assert.equal(
    vault.env?.QA_CUSTOM_STORAGE_STATE,
    "/tmp/vault-random-name.json",
  );
  assert.equal(vault.env?.QA_CUSTOM_AUTH_MODE, "login");
  assert.throws(
    () =>
      buildCustomStage(
        "/tmp/scenarios.json",
        null,
        undefined,
        undefined,
        "login",
      ),
    /storageState/,
  );
});

test("guest run storage explicitly clears inherited account state for imported runtimes", async () => {
  const { sessionStorageEnv } = await import("../runner/sessionMaterialize.js");
  assert.deepEqual(
    {
      ...{ QA_AUTH_STORAGE_STATE: "/ambient/session.json" },
      ...sessionStorageEnv(null),
    },
    { QA_AUTH_STORAGE_STATE: "" },
  );
  assert.deepEqual(
    {
      ...{ QA_AUTH_STORAGE_STATE: "/ambient/session.json" },
      ...sessionStorageEnv("/selected/session.json"),
    },
    { QA_AUTH_STORAGE_STATE: "/selected/session.json" },
  );
});

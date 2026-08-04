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
  assert.equal(stage.env?.QA_TEST_ASSETS_MANIFEST, "/artifacts/run-1/test-assets.json");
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

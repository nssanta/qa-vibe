import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ATLAS_DEMO_PACK } from "../packs.js";
import { TestPackInventorySchema } from "../inventory.js";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const inventoryPath = resolve(repoRoot, "packs/atlas-demo/inventory-v1.json");
const manifestPath = resolve(repoRoot, "packs/atlas-demo/manifest.json");

function expectedStableId(
  project: string,
  file: string,
  titlePath: string[],
): string {
  return `${encodeURIComponent(project)}/${file.split("/").map(encodeURIComponent).join("/")}#${titlePath.map(encodeURIComponent).join("/")}`;
}

test("tracked Atlas v1 inventory validates and preserves stable source identities", async () => {
  const inventory = TestPackInventorySchema.parse(
    JSON.parse(await readFile(inventoryPath, "utf8")),
  );
  assert.deepEqual(inventory.pack, { id: "atlas-demo", version: "v1" });
  assert.deepEqual(inventory.totals, { tests: 3, files: 1, projects: 1 });
  assert.equal(inventory.source.checksum, ATLAS_DEMO_PACK.source?.checksum);
  assert.deepEqual(inventory.projects, [{ id: "atlas", tests: 3, files: 1 }]);
  assert.equal(new Set(inventory.tests.map((item) => item.id)).size, 3);
  for (const item of inventory.tests) {
    assert.equal(
      item.id,
      expectedStableId(item.project, item.file, item.titlePath),
    );
    assert.ok(!item.id.includes(`:${item.line}:`));
    assert.equal(item.expectedStatus, "passed");
  }
});

test("JSON provenance manifest and catalog registry stay aligned", async () => {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const pack = ATLAS_DEMO_PACK;
  assert.equal(pack.id, manifest.id);
  assert.equal(pack.version, manifest.version);
  assert.deepEqual(pack.runtime, manifest.runtime);
  assert.deepEqual(pack.playwrightProjects, manifest.acceptanceProjects);
  assert.equal(pack.source?.acceptanceTests, manifest.expected.acceptanceTests);
  assert.equal(pack.source?.acceptanceFiles, manifest.expected.acceptanceFiles);
  assert.equal(
    pack.playwrightProjects.length,
    manifest.expected.playwrightProjects,
  );
  assert.equal(pack.source?.setupTests, manifest.expected.setupTests);
  assert.equal(pack.source?.setupFiles, manifest.expected.setupFiles);
  assert.equal(pack.source?.nonAcceptance, manifest.expected.nonAcceptance);
  assert.equal(pack.source?.checksum, manifest.source.sourceOnlyChecksum);
  assert.equal(Object.hasOwn(manifest.source, "path"), false);
});

test("inventory schema rejects malformed provenance and negative source locations", async () => {
  const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
  assert.equal(
    TestPackInventorySchema.safeParse({
      ...inventory,
      source: { checksum: "invalid" },
    }).success,
    false,
  );
  assert.equal(
    TestPackInventorySchema.safeParse({
      ...inventory,
      tests: [{ ...inventory.tests[0], line: -1 }],
    }).success,
    false,
  );
});

test("inventory schema supports safe source-relative custom test directories", async () => {
  const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
  for (const file of [
    "e2e/smoke.spec.ts",
    "checks/nested/example.spec.ts",
    "smoke.spec.ts",
  ]) {
    assert.equal(
      TestPackInventorySchema.safeParse({
        ...inventory,
        tests: [{ ...inventory.tests[0], file }],
      }).success,
      true,
      file,
    );
  }
  for (const file of [
    "../outside.spec.ts",
    "tests/../outside.spec.ts",
    "/absolute.spec.ts",
    "e2e\\smoke.spec.ts",
    "C:/absolute.spec.ts",
    "./e2e/smoke.spec.ts",
    "e2e/new\nline.spec.ts",
    "e2e/tab\tname.spec.ts",
  ]) {
    assert.equal(
      TestPackInventorySchema.safeParse({
        ...inventory,
        tests: [{ ...inventory.tests[0], file }],
      }).success,
      false,
      file,
    );
  }
});

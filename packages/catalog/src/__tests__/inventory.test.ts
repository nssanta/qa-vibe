import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MARACUYA_PACK } from "../packs.js";
import { TestPackInventorySchema } from "../inventory.js";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const inventoryPath = resolve(repoRoot, "packs/maracuya/inventory-v21.json");
const manifestPath = resolve(repoRoot, "packs/maracuya/manifest.json");

function expectedStableId(
  project: string,
  file: string,
  titlePath: string[],
): string {
  return `${encodeURIComponent(project)}/${file
    .split("/")
    .map(encodeURIComponent)
    .join("/")}#${titlePath.map(encodeURIComponent).join("/")}`;
}

test("tracked Maracuya v21 inventory validates and has 229 stable identities", async () => {
  const inventory = TestPackInventorySchema.parse(
    JSON.parse(await readFile(inventoryPath, "utf8")),
  );
  assert.deepEqual(inventory.pack, {
    id: "maracuya",
    version: "2026-08-04-full-v21",
  });
  assert.deepEqual(inventory.totals, {
    tests: 229,
    files: 92,
    projects: 9,
  });
  assert.equal(inventory.source.checksum, MARACUYA_PACK.source?.checksum);
  assert.equal(inventory.projects.length, 9);
  assert.equal(
    inventory.projects.reduce((sum, project) => sum + project.tests, 0),
    229,
  );
  assert.equal(new Set(inventory.tests.map((item) => item.id)).size, 229);
  for (const item of inventory.tests) {
    assert.equal(
      item.id,
      expectedStableId(item.project, item.file, item.titlePath),
    );
    assert.ok(!item.id.includes(`:${item.line}:`));
  }
});

test("JSON provenance manifest and catalog registry stay aligned", async () => {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    id: string;
    version: string;
    runtime: { sourceDir: string; inventoryPath: string };
    expected: {
      acceptanceTests: number;
      acceptanceFiles: number;
      playwrightProjects: number;
      setupTests: number;
      setupFiles: number;
    };
    source: { sourceOnlyChecksum: string; commit: string };
    knownProductGaps: Array<{ sourcePath: string; line: number }>;
    heavyFixtures: Array<{
      sourcePath: string;
      line: number;
      bytes: number;
      tempFilePrefix: string;
      reason: string;
    }>;
  };
  assert.equal(MARACUYA_PACK.id, manifest.id);
  assert.equal(MARACUYA_PACK.version, manifest.version);
  assert.deepEqual(MARACUYA_PACK.runtime, manifest.runtime);
  assert.equal(
    MARACUYA_PACK.source?.acceptanceTests,
    manifest.expected.acceptanceTests,
  );
  assert.equal(
    MARACUYA_PACK.source?.acceptanceFiles,
    manifest.expected.acceptanceFiles,
  );
  assert.equal(
    MARACUYA_PACK.playwrightProjects.length,
    manifest.expected.playwrightProjects,
  );
  assert.equal(MARACUYA_PACK.source?.setupTests, manifest.expected.setupTests);
  assert.equal(MARACUYA_PACK.source?.setupFiles, manifest.expected.setupFiles);
  assert.equal(
    MARACUYA_PACK.source?.checksum,
    manifest.source.sourceOnlyChecksum,
  );
  assert.equal(MARACUYA_PACK.source?.commit, manifest.source.commit);
  assert.deepEqual(
    MARACUYA_PACK.knownProductGaps?.map((gap) => ({
      sourcePath: gap.sourcePath,
      line: gap.line,
    })),
    manifest.knownProductGaps.map((gap) => ({
      sourcePath: gap.sourcePath,
      line: gap.line,
    })),
  );
  assert.deepEqual(
    MARACUYA_PACK.heavyFixtures?.map((fixture) => ({
      sourcePath: fixture.sourcePath,
      line: fixture.line,
      bytes: fixture.bytes,
      tempFilePrefix: fixture.tempFilePrefix,
      reason: fixture.reason,
    })),
    manifest.heavyFixtures,
  );
});

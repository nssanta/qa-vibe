import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  assertNoSensitivePayload,
  assertSourcePayloadShape,
  sourcePayloadChecksum,
  sourcePayloadFiles,
  stableJson,
  validateSourceIncludes,
} from "./playwright-inventory.mjs";
import { loadPackManifest, parsePackArgs } from "./test-pack.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const importer = path.join(root, "scripts/sync-pack.mjs");
const auditor = path.join(root, "scripts/audit-pack.mjs");
const included = [
  "package.json",
  "playwright.config.ts",
  "suite-manifest.json",
  "tests/**",
];

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qa-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink(
    path.join(root, "node_modules"),
    path.join(dir, "node_modules"),
  );
  const source = path.join(dir, "explicit source");
  await mkdir(path.join(source, "tests"), { recursive: true });
  await writeFile(path.join(source, "package.json"), '{"type":"module"}\n');
  await writeFile(
    path.join(source, "playwright.config.ts"),
    'import { defineConfig } from "@playwright/test"; export default defineConfig({ testDir: "./tests", projects: [{name:"demo"}] });\n',
  );
  await writeFile(
    path.join(source, "suite-manifest.json"),
    stableJson({
      version: "v1",
      acceptanceProjects: ["demo"],
      setupProjects: [],
      nonAcceptance: [],
    }),
  );
  await writeFile(
    path.join(source, "tests/example.spec.ts"),
    'import { test, expect } from "@playwright/test";\ntest("synthetic fixture", async () => { expect(2 + 2).toBe(4); });\n',
  );
  const { checksum } = await sourcePayloadChecksum(source, included);
  const manifest = {
    id: "synthetic-demo",
    version: "v1",
    runtime: {
      sourceDir: "packs/synthetic-demo/source-v1",
      inventoryPath: "packs/synthetic-demo/inventory-v1.json",
    },
    acceptanceProjects: ["demo"],
    source: {
      suiteVersion: "v1",
      sourceOnlyChecksum: checksum,
      checksumAlgorithm: "sha256-file-list-v1",
      included,
    },
    expected: {
      acceptanceTests: 1,
      acceptanceFiles: 1,
      playwrightProjects: 1,
      setupTests: 0,
      setupFiles: 0,
      nonAcceptance: 0,
    },
  };
  const manifestPath = path.join(dir, "explicit-manifest.json");
  await writeFile(manifestPath, stableJson(manifest));
  return { dir, source, manifest, manifestPath };
}

function run(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function assertPass(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test("generic import is deterministic, source-only and immutable across repeat runs", async (t) => {
  const f = await fixture(t);
  // Unlisted machine-local files are deliberately never imported.
  await writeFile(
    path.join(f.source, "unselected.txt"),
    "not part of the pack",
  );
  const args = ["--source", f.source, "--manifest", f.manifestPath];
  assertPass(run(importer, f.dir, [...args, "--write"]));
  assertPass(run(importer, f.dir, args));
  assertPass(run(importer, f.dir, [...args, "--write"]));
  assertPass(run(auditor, f.dir, ["--manifest", f.manifestPath]));
  const target = path.join(f.dir, f.manifest.runtime.sourceDir);
  assert.deepEqual(
    await sourcePayloadFiles(target, included),
    included
      .filter((name) => name !== "tests/**")
      .concat("tests/example.spec.ts")
      .sort(),
  );
  const inventoryFile = path.join(f.dir, f.manifest.runtime.inventoryPath);
  const originalInventory = await readFile(inventoryFile, "utf8");
  await writeFile(
    path.join(target, "tests/example.spec.ts"),
    "modified immutable source\n",
  );
  const result = run(importer, f.dir, [...args, "--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /immutable target already exists/);
  assert.equal(
    await readFile(path.join(target, "tests/example.spec.ts"), "utf8"),
    "modified immutable source\n",
  );
  assert.equal(await readFile(inventoryFile, "utf8"), originalInventory);
});

test("explicit source wins over a nonportable manifest path field", async (t) => {
  const f = await fixture(t);
  f.manifest.source.path = "unused-machine-path";
  await writeFile(f.manifestPath, stableJson(f.manifest));
  await writeFile(
    path.join(f.source, "suite-manifest.json"),
    stableJson({
      version: "wrong-version",
      acceptanceProjects: ["demo"],
      nonAcceptance: [],
    }),
  );
  for (const source of [f.source, path.relative(f.dir, f.source)]) {
    const result = run(importer, f.dir, [
      "--source",
      source,
      "--manifest",
      f.manifestPath,
    ]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /upstream suite version differs: expected v1, got wrong-version/,
    );
    assert.equal(result.stderr.includes("ENOENT"), false);
  }
});

test("checksum mismatch cannot create a snapshot", async (t) => {
  const f = await fixture(t);
  await writeFile(
    path.join(f.source, "tests/example.spec.ts"),
    "modified input\n",
  );
  const result = run(importer, f.dir, [
    "--source",
    f.source,
    "--manifest",
    f.manifestPath,
    "--write",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /source checksum differs/);
  await assert.rejects(
    readFile(path.join(f.dir, f.manifest.runtime.inventoryPath)),
    { code: "ENOENT" },
  );
});

test("conflicting inventory is checked before creating source output", async (t) => {
  const f = await fixture(t);
  const inventory = path.join(f.dir, f.manifest.runtime.inventoryPath);
  await mkdir(path.dirname(inventory), { recursive: true });
  await writeFile(inventory, "do not replace\n");
  const result = run(importer, f.dir, [
    "--source",
    f.source,
    "--manifest",
    f.manifestPath,
    "--write",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /immutable inventory/);
  assert.equal(await readFile(inventory, "utf8"), "do not replace\n");
  await assert.rejects(
    readFile(path.join(f.dir, f.manifest.runtime.sourceDir, "package.json")),
    { code: "ENOENT" },
  );
});

test("source-only paths reject traversal, credentials, runtime output and symlinks", async (t) => {
  const f = await fixture(t);
  for (const entry of [
    "../secret",
    "/absolute",
    "tests/../private",
    "tests\\file",
    "tests/**/nested",
    ".env",
    "env.prod",
    "src/.auth/token",
    "tests/test-results/data",
    "tests/new\nline.ts",
  ]) {
    assert.throws(() => validateSourceIncludes([entry]), undefined, entry);
  }
  assert.throws(() => validateSourceIncludes(undefined), /explicit list/);
  await symlink(
    path.join(f.source, "package.json"),
    path.join(f.source, "tests/link.ts"),
  );
  await assert.rejects(
    sourcePayloadFiles(f.source, included),
    /non-regular entry/,
  );
  await rm(path.join(f.source, "tests/link.ts"));
  await writeFile(path.join(f.source, "extra.txt"), "unexpected");
  await assert.rejects(
    assertSourcePayloadShape(f.source, included),
    /shape differs/,
  );
});

test("sensitive imported content is rejected without reflecting the secret", async (t) => {
  const f = await fixture(t);
  const fake = "ghp_" + "A1b2C3".repeat(6);
  await writeFile(path.join(f.source, "tests/example.spec.ts"), fake);
  await assert.rejects(
    assertNoSensitivePayload(f.source, included),
    (error) => {
      assert.match(error.message, /sensitive source payload: github-token/);
      assert.equal(error.message.includes(fake), false);
      return true;
    },
  );
});

test("runtime paths must stay within the selected pack and reject symlink parents", async (t) => {
  const f = await fixture(t);
  for (const sourceDir of [
    "../escape",
    "packs/other/source",
    "packs/synthetic-demo/../../escape",
  ]) {
    f.manifest.runtime.sourceDir = sourceDir;
    await writeFile(f.manifestPath, stableJson(f.manifest));
    await assert.rejects(loadPackManifest(f.dir, f.manifestPath));
  }
  f.manifest.runtime.sourceDir = "packs/synthetic-demo/source-v1";
  await writeFile(f.manifestPath, stableJson(f.manifest));
  await symlink(f.source, path.join(f.dir, "packs"));
  await assert.rejects(loadPackManifest(f.dir, f.manifestPath), /symlink/);
});

test("pack arguments require explicit bounded inputs", () => {
  assert.throws(() => parsePackArgs([]), /--manifest is required/);
  assert.throws(
    () => parsePackArgs(["--manifest", "x", "--unexpected"]),
    /invalid argument/,
  );
  assert.throws(
    () => parsePackArgs(["--manifest", "x", "--manifest", "y"]),
    /invalid argument/,
  );
  assert.deepEqual(
    parsePackArgs(
      ["--source", "input", "--manifest", "manifest.json", "--write"],
      { sourceRequired: true },
    ),
    { source: "input", manifest: "manifest.json", write: true },
  );
});

test("source allowlist preserves ordinary env source modules", () => {
  const entries = ["src/env.ts", "src/environment.ts", "src/env.mjs"];
  assert.deepEqual(validateSourceIncludes(entries), entries);
});

test("inventory and importer preserve non-default nested project test directories", async (t) => {
  const f = await fixture(t);
  await rm(path.join(f.source, "tests"), { recursive: true });
  await mkdir(path.join(f.source, "e2e/nested"), { recursive: true });
  await mkdir(path.join(f.source, "checks/second"), { recursive: true });
  await writeFile(
    path.join(f.source, "playwright.config.ts"),
    'import { defineConfig } from "@playwright/test"; export default defineConfig({ testDir: ".", projects: [{name:"demo",testDir:"./e2e"},{name:"nested",testDir:"./checks/second"}] });\n',
  );
  await writeFile(
    path.join(f.source, "e2e/nested/example.spec.ts"),
    'import { test, expect } from "@playwright/test"; test("one", () => expect(1).toBe(1));\n',
  );
  await writeFile(
    path.join(f.source, "checks/second/example.spec.ts"),
    'import { test, expect } from "@playwright/test"; test("two", () => expect(2).toBe(2));\n',
  );
  f.manifest.acceptanceProjects = ["demo", "nested"];
  f.manifest.expected = {
    ...f.manifest.expected,
    acceptanceTests: 2,
    acceptanceFiles: 2,
    playwrightProjects: 2,
  };
  f.manifest.source.included = [
    "package.json",
    "playwright.config.ts",
    "suite-manifest.json",
    "e2e/**",
    "checks/**",
  ];
  await writeFile(
    path.join(f.source, "suite-manifest.json"),
    stableJson({
      version: "v1",
      acceptanceProjects: ["demo", "nested"],
      setupProjects: [],
      nonAcceptance: [],
    }),
  );
  f.manifest.source.sourceOnlyChecksum = (
    await sourcePayloadChecksum(f.source, f.manifest.source.included)
  ).checksum;
  await writeFile(f.manifestPath, stableJson(f.manifest));
  assertPass(
    run(importer, f.dir, [
      "--source",
      f.source,
      "--manifest",
      f.manifestPath,
      "--write",
    ]),
  );
  assertPass(run(auditor, f.dir, ["--manifest", f.manifestPath]));
  const inventory = JSON.parse(
    await readFile(path.join(f.dir, f.manifest.runtime.inventoryPath), "utf8"),
  );
  assert.deepEqual(
    inventory.tests.map((item) => item.file),
    ["e2e/nested/example.spec.ts", "checks/second/example.spec.ts"],
  );
  for (const item of inventory.tests) {
    const cwd = path.join(f.dir, f.manifest.runtime.sourceDir);
    // Each certified path must support an actual exact source selection.
    const result = run(
      path.join(root, "node_modules/@playwright/test/cli.js"),
      cwd,
      [
        "test",
        "--config=playwright.config.ts",
        `--project=${item.project}`,
        `${item.file}:${item.line}`,
        "--reporter=json",
        "--output",
        path.join(f.dir, "results"),
      ],
    );
    assertPass(result);
    assert.equal(JSON.parse(result.stdout).stats.expected, 1);
  }
});

test("inventory supports a non-default global testDir without a tests prefix", async (t) => {
  const f = await fixture(t);
  await mkdir(path.join(f.source, "e2e/nested"), { recursive: true });
  await writeFile(
    path.join(f.source, "e2e/nested/smoke.spec.ts"),
    'import { test } from "@playwright/test"; test("smoke", () => {});\n',
  );
  await writeFile(
    path.join(f.source, "playwright.config.ts"),
    'import { defineConfig } from "@playwright/test"; export default defineConfig({ testDir: "./e2e", projects: [{name:"demo"}] });\n',
  );
  const { buildPlaywrightInventory } =
    await import("./playwright-inventory.mjs");
  const inventory = await buildPlaywrightInventory({
    repoRoot: f.dir,
    sourceDir: f.source,
    packId: "synthetic-demo",
    version: "v1",
    projects: ["demo"],
    sourceChecksum: "0".repeat(64),
  });
  assert.equal(inventory.tests[0].file, "e2e/nested/smoke.spec.ts");
});

test("inventory rejects projects that collect outside the source pack", async (t) => {
  const f = await fixture(t);
  await mkdir(path.join(f.dir, "outside"));
  await writeFile(
    path.join(f.dir, "outside/test.spec.ts"),
    'import { test } from "@playwright/test"; test("outside", () => {});\n',
  );
  await writeFile(
    path.join(f.source, "playwright.config.ts"),
    'import { defineConfig } from "@playwright/test"; export default defineConfig({ testDir: "../outside", projects: [{name:"demo"}] });\n',
  );
  const { buildPlaywrightInventory } =
    await import("./playwright-inventory.mjs");
  await assert.rejects(
    buildPlaywrightInventory({
      repoRoot: f.dir,
      sourceDir: f.source,
      packId: "synthetic-demo",
      version: "v1",
      projects: ["demo"],
      sourceChecksum: "0".repeat(64),
    }),
    /outside the source pack/,
  );
});

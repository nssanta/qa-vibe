import { access, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import {
  buildPlaywrightInventory,
  assertSourcePayloadShape,
  assertNoSensitivePayload,
  sourcePayloadChecksum,
  stableJson,
} from "./lib/playwright-inventory.mjs";

const repoRoot = process.cwd();
const packRoot = path.join(repoRoot, "packs", "maracuya");
const manifest = JSON.parse(
  await readFile(path.join(packRoot, "manifest.json"), "utf8"),
);
const source = path.resolve(repoRoot, manifest.runtime.sourceDir);
const inventoryPath = path.resolve(repoRoot, manifest.runtime.inventoryPath);

function assertInsideRepo(targetPath, label) {
  const rel = path.relative(repoRoot, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${label} escapes repository root: ${targetPath}`);
  }
}

assertInsideRepo(source, "runtime.sourceDir");
assertInsideRepo(inventoryPath, "runtime.inventoryPath");

for (const required of [
  "playwright.config.ts",
  "suite-manifest.json",
  "tests",
]) {
  await access(path.join(source, required));
}
for (const gap of manifest.knownProductGaps ?? []) {
  await access(path.join(source, gap.sourcePath));
}
for (const fixture of manifest.heavyFixtures ?? []) {
  await access(path.join(source, fixture.sourcePath));
  if (!Number.isSafeInteger(fixture.bytes) || fixture.bytes <= 0) {
    throw new Error(`heavy fixture has invalid byte count: ${fixture.sourcePath}`);
  }
  if (typeof fixture.tempFilePrefix !== "string" || fixture.tempFilePrefix === "") {
    throw new Error(`heavy fixture has invalid temp prefix: ${fixture.sourcePath}`);
  }
}
for (const forbidden of [
  ".env",
  ".env.example",
  ".auth",
  "node_modules",
  "playwright-report",
  "test-results",
  "reports",
  "artifacts",
]) {
  try {
    await access(path.join(source, forbidden));
    throw new Error(`forbidden pack payload: ${forbidden}`);
  } catch (error) {
    if (
      error instanceof Error &&
      !("code" in error && error.code === "ENOENT")
    ) {
      throw error;
    }
  }
}

const suite = JSON.parse(
  await readFile(path.join(source, "suite-manifest.json"), "utf8"),
);
if (
  JSON.stringify(suite.acceptanceProjects) !==
  JSON.stringify(manifest.acceptanceProjects)
) {
  throw new Error("acceptance project list differs from pack manifest");
}
if (
  suite.nonAcceptance.length !== manifest.expected.nonAcceptance ||
  (suite.expectedFailures?.length ?? 0) !== 0
) {
  throw new Error("suite manifest non-acceptance counts differ");
}

const payload = await sourcePayloadChecksum(source);
await assertSourcePayloadShape(source);
await assertNoSensitivePayload(source);
if (payload.checksum !== manifest.source.sourceOnlyChecksum) {
  throw new Error(
    `pack checksum differs: expected ${manifest.source.sourceOnlyChecksum}, got ${payload.checksum}`,
  );
}

const sourceVersion = (
  await readFile(path.join(source, "scripts", "suite-meta.mjs"), "utf8")
).match(/suiteVersion\s*=\s*['"]([^'"]+)['"]/)?.[1];
if (
  sourceVersion !== manifest.version ||
  sourceVersion !== manifest.source.suiteVersion
) {
  throw new Error(
    `suite version differs: manifest=${manifest.version}, source=${sourceVersion ?? "unknown"}`,
  );
}

const suiteAudit = spawnSync(process.execPath, ["scripts/check-suite.mjs"], {
  cwd: source,
  encoding: "utf8",
});
if (suiteAudit.status !== 0) {
  process.stderr.write(suiteAudit.stdout || "");
  process.stderr.write(suiteAudit.stderr || "");
  process.exit(suiteAudit.status ?? 1);
}

const inventory = await buildPlaywrightInventory({
  repoRoot,
  sourceDir: source,
  packId: manifest.id,
  version: manifest.version,
  projects: manifest.acceptanceProjects,
  sourceChecksum: payload.checksum,
});
for (const [label, entries] of [
  ["known product gap", manifest.knownProductGaps ?? []],
  ["heavy fixture", manifest.heavyFixtures ?? []],
]) {
  for (const entry of entries) {
    const matching = inventory.tests.filter(
      (test) => test.file === entry.sourcePath && test.line === entry.line,
    );
    if (matching.length !== 1) {
      throw new Error(
        `${label} must resolve to exactly one immutable inventory test: ${entry.sourcePath}:${entry.line}`,
      );
    }
  }
}
if (
  inventory.totals.tests !== manifest.expected.acceptanceTests ||
  inventory.totals.files !== manifest.expected.acceptanceFiles ||
  inventory.totals.projects !== manifest.expected.playwrightProjects
) {
  throw new Error(
    `acceptance inventory differs: expected ${manifest.expected.acceptanceTests}/${manifest.expected.acceptanceFiles}/${manifest.expected.playwrightProjects}, got ${inventory.totals.tests}/${inventory.totals.files}/${inventory.totals.projects}`,
  );
}

const setup = await buildPlaywrightInventory({
  repoRoot,
  sourceDir: source,
  packId: manifest.id,
  version: manifest.version,
  projects: ["setup"],
  sourceChecksum: payload.checksum,
});
if (
  setup.totals.tests !== manifest.expected.setupTests ||
  setup.totals.files !== manifest.expected.setupFiles
) {
  throw new Error(
    `setup inventory differs: expected ${manifest.expected.setupTests}/${manifest.expected.setupFiles}, got ${setup.totals.tests}/${setup.totals.files}`,
  );
}

const trackedInventory = await readFile(inventoryPath, "utf8");
if (trackedInventory !== stableJson(inventory)) {
  throw new Error("tracked inventory differs from Playwright collection");
}

console.log(
  `[MARACUYA_PACK] PASS version=${manifest.version} acceptance=${inventory.totals.tests}/${inventory.totals.files}/${inventory.totals.projects} setup=${setup.totals.tests}/${setup.totals.files} nonAcceptance=${suite.nonAcceptance.length}`,
);

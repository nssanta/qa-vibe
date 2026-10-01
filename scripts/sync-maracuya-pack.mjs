import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { execFileSync } from "node:child_process";
import {
  buildPlaywrightInventory,
  assertSourcePayloadShape,
  assertNoSensitivePayload,
  MARACUYA_SOURCE_DIRS,
  MARACUYA_SOURCE_FILES,
  sourcePayloadChecksum,
  stableJson,
} from "./lib/playwright-inventory.mjs";

const sourceInput = process.env.MARACUYA_E2E_SOURCE;
if (!sourceInput?.trim()) {
  console.error(
    "MARACUYA_E2E_SOURCE is required. Set it to a clean upstream E2E checkout before running this importer.",
  );
  process.exit(1);
}

const repoRoot = process.cwd();
const packRoot = path.join(repoRoot, "packs", "maracuya");
const manifest = JSON.parse(
  await readFile(path.join(packRoot, "manifest.json"), "utf8"),
);
const source = path.resolve(sourceInput);
const target = path.resolve(repoRoot, manifest.runtime.sourceDir);
const inventoryPath = path.resolve(repoRoot, manifest.runtime.inventoryPath);
const write = process.argv.includes("--write");

if (manifest.source.commit) {
  const commit = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (commit !== manifest.source.commit) {
    throw new Error(
      `upstream Git revision differs: expected ${manifest.source.commit}, got ${commit}`,
    );
  }
  const status = execFileSync("git", ["-C", source, "status", "--porcelain"], {
    encoding: "utf8",
  });
  if (status !== "") {
    throw new Error(
      "upstream E2E checkout must be clean before immutable import",
    );
  }
}

function assertInsideRepo(targetPath, label) {
  const rel = path.relative(repoRoot, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${label} escapes repository root: ${targetPath}`);
  }
}

assertInsideRepo(target, "runtime.sourceDir");
assertInsideRepo(inventoryPath, "runtime.inventoryPath");

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function copyPayload(from, to) {
  await mkdir(to, { recursive: true });
  for (const file of MARACUYA_SOURCE_FILES) {
    await mkdir(path.dirname(path.join(to, file)), { recursive: true });
    await cp(path.join(from, file), path.join(to, file), {
      recursive: false,
      errorOnExist: true,
    });
  }
  for (const dir of MARACUYA_SOURCE_DIRS) {
    await cp(path.join(from, dir), path.join(to, dir), {
      recursive: true,
      errorOnExist: true,
    });
  }
}

const suiteMeta = await readFile(
  path.join(source, "scripts", "suite-meta.mjs"),
  "utf8",
);
const sourceVersion = suiteMeta.match(
  /suiteVersion\s*=\s*['"]([^'"]+)['"]/,
)?.[1];
if (sourceVersion !== manifest.source.suiteVersion) {
  throw new Error(
    `upstream suite version differs: expected ${manifest.source.suiteVersion}, got ${sourceVersion ?? "unknown"}`,
  );
}

const tempRoot = await mkdtemp(path.join(packRoot, ".sync-"));
const staged = path.join(tempRoot, "source");
try {
  await copyPayload(source, staged);
  await assertSourcePayloadShape(staged);
  await assertNoSensitivePayload(staged);
  const stagedPayload = await sourcePayloadChecksum(staged);
  if (stagedPayload.checksum !== manifest.source.sourceOnlyChecksum) {
    throw new Error(
      `upstream checksum differs: expected ${manifest.source.sourceOnlyChecksum}, got ${stagedPayload.checksum}`,
    );
  }

  const stagedNodeModules = path.join(staged, "node_modules");
  await symlink(path.join(repoRoot, "node_modules"), stagedNodeModules);
  let inventory;
  try {
    inventory = await buildPlaywrightInventory({
      repoRoot,
      sourceDir: staged,
      packId: manifest.id,
      version: manifest.version,
      projects: manifest.acceptanceProjects,
      sourceChecksum: stagedPayload.checksum,
    });
  } finally {
    await rm(stagedNodeModules, { recursive: true, force: true });
  }
  const expected = manifest.expected;
  if (
    inventory.totals.tests !== expected.acceptanceTests ||
    inventory.totals.files !== expected.acceptanceFiles ||
    inventory.totals.projects !== expected.playwrightProjects
  ) {
    throw new Error(
      `upstream inventory differs: expected ${expected.acceptanceTests}/${expected.acceptanceFiles}/${expected.playwrightProjects}, got ${inventory.totals.tests}/${inventory.totals.files}/${inventory.totals.projects}`,
    );
  }

  if (write) {
    if (await exists(target)) {
      await assertSourcePayloadShape(target);
      const current = await sourcePayloadChecksum(target);
      if (current.checksum !== stagedPayload.checksum) {
        throw new Error(
          `immutable target already exists with another checksum: ${target}`,
        );
      }
    } else {
      await rename(staged, target);
    }
    const serialized = stableJson(inventory);
    if (await exists(inventoryPath)) {
      const current = await readFile(inventoryPath, "utf8");
      if (current !== serialized) {
        throw new Error(
          `immutable inventory already exists with other content: ${inventoryPath}`,
        );
      }
    } else {
      await writeFile(inventoryPath, serialized, {
        encoding: "utf8",
        flag: "wx",
      });
    }
    console.log(
      `[MARACUYA_SYNC] WRITTEN version=${manifest.version} files=${stagedPayload.files.length} tests=${inventory.totals.tests}`,
    );
  } else {
    if (!(await exists(target))) {
      throw new Error(`immutable target is missing: ${target}`);
    }
    const current = await sourcePayloadChecksum(target);
    await assertSourcePayloadShape(target);
    if (current.checksum !== stagedPayload.checksum) {
      throw new Error(
        `tracked snapshot differs from upstream: ${current.checksum} != ${stagedPayload.checksum}`,
      );
    }
    const trackedInventory = await readFile(inventoryPath, "utf8");
    if (trackedInventory !== stableJson(inventory)) {
      throw new Error("tracked inventory differs from generated inventory");
    }
    console.log(
      `[MARACUYA_SYNC] PASS version=${manifest.version} files=${current.files.length} tests=${inventory.totals.tests}`,
    );
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

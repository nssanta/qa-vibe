import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildPlaywrightInventory,
  assertSourcePayloadShape,
  assertNoSensitivePayload,
  sourcePayloadChecksum,
  validateSourceIncludes,
} from "./playwright-inventory.mjs";

/** Paths are trusted only after checking every existing component for symlinks. */
export async function repositoryPath(repoRoot, relative, label) {
  if (
    typeof relative !== "string" ||
    !relative ||
    relative.includes("\\") ||
    path.isAbsolute(relative) ||
    relative.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`${label} must be a repository-relative path`);
  }
  const target = path.resolve(repoRoot, relative);
  for (
    let cursor = target;
    cursor !== repoRoot;
    cursor = path.dirname(cursor)
  ) {
    try {
      if ((await lstat(cursor)).isSymbolicLink())
        throw new Error(`${label} contains a symlink`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return target;
}

export async function loadPackManifest(repoRoot, manifestPath) {
  const manifest = JSON.parse(
    await readFile(path.resolve(repoRoot, manifestPath), "utf8"),
  );
  if (
    !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(manifest.id ?? "") ||
    typeof manifest.version !== "string" ||
    !manifest.version
  ) {
    throw new Error("manifest requires a valid pack id and version");
  }
  if (
    !Array.isArray(manifest.acceptanceProjects) ||
    manifest.acceptanceProjects.length === 0 ||
    new Set(manifest.acceptanceProjects).size !==
      manifest.acceptanceProjects.length ||
    manifest.acceptanceProjects.some(
      (project) => typeof project !== "string" || !project.trim(),
    )
  ) {
    throw new Error("manifest requires unique acceptanceProjects");
  }
  if (
    !/^[a-f0-9]{64}$/.test(manifest.source?.sourceOnlyChecksum ?? "") ||
    manifest.source?.checksumAlgorithm !== "sha256-file-list-v1" ||
    manifest.source?.suiteVersion !== manifest.version
  ) {
    throw new Error("manifest requires versioned sha256 source provenance");
  }
  validateSourceIncludes(manifest.source.included);
  for (const key of [
    "acceptanceTests",
    "acceptanceFiles",
    "playwrightProjects",
    "setupTests",
    "setupFiles",
    "nonAcceptance",
  ]) {
    if (
      !Number.isSafeInteger(manifest.expected?.[key]) ||
      manifest.expected[key] < 0
    )
      throw new Error(`manifest has invalid expected.${key}`);
  }
  if (
    manifest.expected.playwrightProjects !== manifest.acceptanceProjects.length
  )
    throw new Error("manifest project count differs");
  const sourceDir = await repositoryPath(
    repoRoot,
    manifest.runtime?.sourceDir,
    "runtime.sourceDir",
  );
  const inventoryPath = await repositoryPath(
    repoRoot,
    manifest.runtime?.inventoryPath,
    "runtime.inventoryPath",
  );
  if (
    !manifest.runtime.sourceDir.startsWith(`packs/${manifest.id}/`) ||
    !manifest.runtime.inventoryPath.startsWith(`packs/${manifest.id}/`) ||
    inventoryPath.startsWith(sourceDir + path.sep)
  ) {
    throw new Error(
      "runtime files must belong to this pack, with inventory outside source",
    );
  }
  return { manifest, sourceDir, inventoryPath };
}

/** Collection executes trusted source configuration but never runs browser tests. */
export async function inspectPackSource({ repoRoot, sourceDir, manifest }) {
  const included = manifest.source.included;
  await assertSourcePayloadShape(sourceDir, included);
  await assertNoSensitivePayload(sourceDir, included);
  const suite = JSON.parse(
    await readFile(path.join(sourceDir, "suite-manifest.json"), "utf8"),
  );
  if (suite.version !== manifest.version)
    throw new Error(
      `upstream suite version differs: expected ${manifest.version}, got ${suite.version ?? "unknown"}`,
    );
  if (
    JSON.stringify(suite.acceptanceProjects) !==
    JSON.stringify(manifest.acceptanceProjects)
  )
    throw new Error("acceptance project list differs from pack manifest");
  if (
    !Array.isArray(suite.nonAcceptance) ||
    suite.nonAcceptance.length !== manifest.expected.nonAcceptance
  )
    throw new Error("non-acceptance count differs");
  const payload = await sourcePayloadChecksum(sourceDir, included);
  if (payload.checksum !== manifest.source.sourceOnlyChecksum)
    throw new Error(
      `source checksum differs: expected ${manifest.source.sourceOnlyChecksum}, got ${payload.checksum}`,
    );
  const options = {
    repoRoot,
    sourceDir,
    packId: manifest.id,
    version: manifest.version,
    sourceChecksum: payload.checksum,
  };
  const inventory = await buildPlaywrightInventory({
    ...options,
    projects: manifest.acceptanceProjects,
  });
  if (
    inventory.totals.tests !== manifest.expected.acceptanceTests ||
    inventory.totals.files !== manifest.expected.acceptanceFiles ||
    inventory.totals.projects !== manifest.expected.playwrightProjects
  )
    throw new Error("acceptance inventory counts differ from manifest");
  const setupProjects = suite.setupProjects ?? [];
  if (
    !Array.isArray(setupProjects) ||
    setupProjects.some((project) =>
      manifest.acceptanceProjects.includes(project),
    )
  )
    throw new Error("setupProjects must be separate from acceptanceProjects");
  const setup = setupProjects.length
    ? await buildPlaywrightInventory({ ...options, projects: setupProjects })
    : { totals: { tests: 0, files: 0 } };
  if (
    setup.totals.tests !== manifest.expected.setupTests ||
    setup.totals.files !== manifest.expected.setupFiles
  )
    throw new Error("setup inventory counts differ from manifest");
  for (const entry of [
    ...(manifest.knownProductGaps ?? []),
    ...(manifest.heavyFixtures ?? []),
  ]) {
    if (
      inventory.tests.filter(
        (test) => test.file === entry.sourcePath && test.line === entry.line,
      ).length !== 1
    )
      throw new Error(
        "pack annotation must identify exactly one inventory test",
      );
  }
  for (const entry of manifest.heavyFixtures ?? []) {
    if (
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes <= 0 ||
      typeof entry.tempFilePrefix !== "string" ||
      !entry.tempFilePrefix
    )
      throw new Error("invalid heavy fixture metadata");
  }
  return { payload, inventory, setup };
}

export function parsePackArgs(args, { sourceRequired = false } = {}) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === "--write" && sourceRequired) {
      values.write = true;
      continue;
    }
    if (
      !["--source", "--manifest"].includes(key) ||
      (!sourceRequired && key === "--source") ||
      !args[index + 1]?.trim() ||
      args[index + 1].startsWith("--") ||
      values[key.slice(2)] !== undefined
    ) {
      throw new Error(`invalid argument: ${key}`);
    }
    values[key.slice(2)] = args[++index];
  }
  if (sourceRequired && !values.source)
    throw new Error(
      "--source is required. Supply a trusted source-only test checkout explicitly.",
    );
  if (!values.manifest)
    throw new Error(
      "--manifest is required. Supply a versioned pack manifest explicitly.",
    );
  return values;
}

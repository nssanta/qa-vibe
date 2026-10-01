import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  assertSourcePayloadShape,
  sourcePayloadChecksum,
  sourcePayloadFiles,
  stableJson,
} from "./lib/playwright-inventory.mjs";
import {
  inspectPackSource,
  loadPackManifest,
  parsePackArgs,
} from "./lib/test-pack.mjs";

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

let tempRoot;
try {
  const args = parsePackArgs(process.argv.slice(2), { sourceRequired: true });
  const repoRoot = process.cwd();
  const {
    manifest,
    sourceDir: target,
    inventoryPath,
  } = await loadPackManifest(repoRoot, args.manifest);
  const source = path.resolve(args.source);
  if (manifest.source.commit) {
    const commit = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    if (commit !== manifest.source.commit)
      throw new Error("upstream Git revision differs from manifest");
    if (
      execFileSync("git", ["-C", source, "status", "--porcelain"], {
        encoding: "utf8",
      }) !== ""
    )
      throw new Error(
        "upstream checkout must be clean before immutable import",
      );
  }
  // Stage under this repository so its installed Playwright dependency resolves.
  const packRoot = path.dirname(target);
  await mkdir(packRoot, { recursive: true });
  tempRoot = await mkdtemp(path.join(packRoot, ".sync-"));
  const staged = path.join(tempRoot, "source");
  for (const file of await sourcePayloadFiles(
    source,
    manifest.source.included,
  )) {
    await mkdir(path.dirname(path.join(staged, file)), { recursive: true });
    await copyFile(path.join(source, file), path.join(staged, file));
  }
  const { payload, inventory } = await inspectPackSource({
    repoRoot,
    sourceDir: staged,
    manifest,
  });
  const serialized = stableJson(inventory);
  const targetExists = await exists(target);
  const inventoryExists = await exists(inventoryPath);
  // Check both immutable outputs before creating either one.
  if (targetExists) {
    await assertSourcePayloadShape(target, manifest.source.included);
    if (
      (await sourcePayloadChecksum(target, manifest.source.included))
        .checksum !== payload.checksum
    )
      throw new Error("immutable target already exists with another checksum");
  }
  if (inventoryExists && (await readFile(inventoryPath, "utf8")) !== serialized)
    throw new Error("immutable inventory already exists with other content");
  if (args.write) {
    if (!targetExists) await rename(staged, target);
    if (!inventoryExists)
      await writeFile(inventoryPath, serialized, {
        encoding: "utf8",
        flag: "wx",
      });
  } else if (!targetExists || !inventoryExists) {
    throw new Error(
      "immutable source or inventory is missing; use --write to create it",
    );
  }
  console.log(
    `[PACK_SYNC] ${args.write ? "VERIFIED/WRITTEN" : "PASS"} ${manifest.id}@${manifest.version} files=${payload.files.length} tests=${inventory.totals.tests}`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
}

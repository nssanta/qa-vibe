import { readFile } from "node:fs/promises";
import { stableJson } from "./lib/playwright-inventory.mjs";
import {
  inspectPackSource,
  loadPackManifest,
  parsePackArgs,
} from "./lib/test-pack.mjs";

try {
  const args = parsePackArgs(process.argv.slice(2));
  const repoRoot = process.cwd();
  const { manifest, sourceDir, inventoryPath } = await loadPackManifest(
    repoRoot,
    args.manifest,
  );
  const { inventory } = await inspectPackSource({
    repoRoot,
    sourceDir,
    manifest,
  });
  if ((await readFile(inventoryPath, "utf8")) !== stableJson(inventory))
    throw new Error("tracked inventory differs from Playwright collection");
  console.log(
    `[PACK_AUDIT] PASS ${manifest.id}@${manifest.version} tests=${inventory.totals.tests} files=${inventory.totals.files} projects=${inventory.totals.projects}`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

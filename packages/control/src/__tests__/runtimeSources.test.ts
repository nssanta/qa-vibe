import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifiedPackRuntimeSource } from "../testPacks/runtime.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
async function runtimeFixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "qa-runtime-source-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "packs/atlas-demo/source-v1");
  await mkdir(join(source, "e2e/nested"), { recursive: true });
  for (const file of [
    "playwright.config.ts",
    "suite-manifest.json",
    "e2e/nested/smoke.spec.ts",
  ])
    await writeFile(join(source, file), "{}");
  const inventory = JSON.parse(
    await readFile(join(root, "packs/atlas-demo/inventory-v1.json"), "utf8"),
  );
  for (const item of inventory.tests) item.file = "e2e/nested/smoke.spec.ts";
  await writeFile(
    join(dir, "packs/atlas-demo/inventory-v1.json"),
    JSON.stringify(inventory),
  );
  return { dir, source, input: { root: dir, id: "atlas-demo", version: "v1" } };
}

test("runtime validation follows safe inventory files without requiring tests/", async (t) => {
  const { source, input } = await runtimeFixture(t);
  assert.equal(await verifiedPackRuntimeSource(input), resolve(source));
  await rm(join(source, "e2e/nested/smoke.spec.ts"));
  await assert.rejects(verifiedPackRuntimeSource(input), /ENOENT/);
});

test("runtime validation rejects source-file symlinks escaping the immutable source", async (t) => {
  const { dir, source, input } = await runtimeFixture(t);
  await writeFile(join(dir, "outside.spec.ts"), "{}");
  await rm(join(source, "e2e/nested/smoke.spec.ts"));
  await symlink(
    join(dir, "outside.spec.ts"),
    join(source, "e2e/nested/smoke.spec.ts"),
  );
  await assert.rejects(verifiedPackRuntimeSource(input), /escapes/);
});

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readVerifiedTestPackInventory } from "./inventory.js";

function assertContained(parent: string, child: string): void {
  const rel = relative(parent, child);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("pack runtime path escapes its trusted root");
  }
}

/** Resolve trusted runtime files using the inventory, independent of testDir. */
export async function verifiedPackRuntimeSource(input: {
  root: string;
  id: string;
  version: string;
}): Promise<string> {
  const root = await realpath(resolve(input.root));
  const { pack, inventory } = await readVerifiedTestPackInventory({
    ...input,
    root,
  });
  if (!pack.runtime?.sourceDir) throw new Error("pack has no source runtime");
  const declared = resolve(root, pack.runtime.sourceDir);
  assertContained(root, declared);
  const source = await realpath(declared);
  assertContained(root, source);
  if (!(await stat(source)).isDirectory())
    throw new Error("pack source is not a directory");
  const files = new Set([
    "playwright.config.ts",
    "suite-manifest.json",
    ...inventory.tests.map((test) => test.file),
  ]);
  for (const file of files) {
    const declaredFile = resolve(source, file);
    assertContained(source, declaredFile);
    const actual = await realpath(declaredFile);
    assertContained(source, actual);
    if (!(await stat(actual)).isFile())
      throw new Error("pack runtime entry is not a file");
  }
  return source;
}

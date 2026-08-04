import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  TestPackInventorySchema,
  resolveTestPack,
  type TestPackInventory,
  type TestPackManifest,
} from "@qa/catalog";

/**
 * Loads one immutable pack inventory only from the trusted repository root.
 *
 * The manifest checksum is checked together with id/version.  This prevents a
 * stale JSON counter (or a path outside the checkout) from becoming runnable
 * scope.
 */
export async function readVerifiedTestPackInventory(input: {
  root: string;
  id: string;
  version: string;
}): Promise<{ pack: TestPackManifest; inventory: TestPackInventory }> {
  const pack = resolveTestPack({ id: input.id, version: input.version });
  if (!pack.runtime?.inventoryPath) {
    throw new Error(`inventory недоступен для ${pack.id}@${pack.version}`);
  }

  const root = resolve(input.root);
  const inventoryPath = resolve(root, pack.runtime.inventoryPath);
  if (inventoryPath !== root && !inventoryPath.startsWith(`${root}/`)) {
    throw new Error("небезопасный путь inventory");
  }

  const inventory = TestPackInventorySchema.parse(
    JSON.parse(await readFile(inventoryPath, "utf8")),
  );
  if (
    inventory.pack.id !== pack.id ||
    inventory.pack.version !== pack.version ||
    inventory.source.checksum !== pack.source?.checksum
  ) {
    throw new Error("inventory не соответствует manifest");
  }
  return { pack, inventory };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assetIdsFromSteps,
  normalizeAssetFileName,
  resolveAssetPath,
} from "../testAssets/library.js";

test("test-assets: server normalizes display name and never uses it as a path", () => {
  assert.equal(normalizeAssetFileName("../../proof.png"), "proof.png");
  assert.throws(() => normalizeAssetFileName(".."), /некорректное имя/);
});

test("test-assets: malformed storage key cannot escape project library root", () => {
  assert.equal(
    resolveAssetPath("/var/qa/assets", "p1/asset.a.bin"),
    "/var/qa/assets/p1/asset.a.bin",
  );
  assert.throws(
    () => resolveAssetPath("/var/qa/assets", "../../etc/passwd"),
    /за пределы/,
  );
});

test("test-assets: runner manifest includes only upload_asset ids", () => {
  const ids = assetIdsFromSteps([
    { type: "open_page", path: "/" },
    {
      type: "upload_asset",
      assetId: "asset.one",
      selector: "input",
      name: "one",
    },
    {
      type: "upload_asset",
      assetId: "asset.one",
      selector: "input",
      name: "one",
    },
  ]);
  assert.deepEqual(ids, ["asset.one"]);
});

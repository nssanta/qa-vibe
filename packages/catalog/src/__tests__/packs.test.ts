import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARACUYA_PACK,
  MARACUYA_PACK_V8,
  listTestPacks,
  resolveTestPack,
  resolveTestPacks,
  stepTemplatesForPacks,
} from "../packs.js";

test("generic-web не включает шаги, исполнители которых завязаны на Maracuya", () => {
  const types = stepTemplatesForPacks([
    { id: "generic-web", version: "1" },
  ]).map((template) => template.type);
  assert.ok(!types.includes("upload_file"));
  assert.ok(!types.includes("logout"));
  assert.ok(!types.includes("chat_ask"));
  assert.ok(!types.includes("login_email_code"));
});

test("Maracuya pack включает доменные upload/logout шаги", () => {
  const types = stepTemplatesForPacks([
    { id: "maracuya", version: MARACUYA_PACK.version },
  ]).map((template) => template.type);
  assert.ok(types.includes("upload_file"));
  assert.ok(types.includes("logout"));
});

test("resolveTestPacks отклоняет неизвестную версию", () => {
  assert.throws(
    () => resolveTestPacks([{ id: "generic-web", version: "999" }]),
    /не поддерживается/,
  );
  assert.equal(
    resolveTestPacks([{ id: "maracuya", version: "2026-07-29-full-v8" }])
      .length,
    2,
  );
  assert.equal(
    resolveTestPacks([{ id: "maracuya", version: "2026-07-29-full-v9" }])
      .length,
    2,
  );
  assert.equal(
    resolveTestPack({ id: "maracuya" }).version,
    MARACUYA_PACK.version,
  );
  assert.equal(
    resolveTestPack({
      id: "maracuya",
      version: MARACUYA_PACK_V8.version,
    }).runtime?.sourceDir,
    "packs/maracuya/source-v8",
  );
});

test("Maracuya current manifest advertises strict acceptance and inventory counts", () => {
  const pack = listTestPacks().find((item) => item.id === "maracuya");
  assert.ok(pack);
  assert.equal(pack.version, "2026-08-03-full-v20");
  assert.equal(pack.runtime?.sourceDir, "packs/maracuya/source-v20");
  assert.equal(pack.runtime?.inventoryPath, "packs/maracuya/inventory-v20.json");
  assert.equal(pack.playwrightProjects.length, 9);
  assert.equal(pack.source?.acceptanceTests, 203);
  assert.equal(pack.source?.acceptanceFiles, 82);
  assert.equal(pack.source?.setupTests, 1);
  assert.equal(pack.source?.setupFiles, 1);
});

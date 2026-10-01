import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARACUYA_PACK,
  MARACUYA_PACK_V20,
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
    resolveTestPacks([{ id: "maracuya", version: MARACUYA_PACK_V20.version }])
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

test("Maracuya v21 manifest advertises strict acceptance, gaps and heavy fixture", () => {
  const pack = listTestPacks().find((item) => item.id === "maracuya");
  assert.ok(pack);
  assert.equal(pack.version, "2026-08-04-full-v21");
  assert.equal(pack.runtime?.sourceDir, "packs/maracuya/source-v21");
  assert.equal(
    pack.runtime?.inventoryPath,
    "packs/maracuya/inventory-v21.json",
  );
  assert.equal(pack.playwrightProjects.length, 9);
  assert.equal(pack.source?.acceptanceTests, 229);
  assert.equal(pack.source?.acceptanceFiles, 92);
  assert.equal(pack.source?.setupTests, 1);
  assert.equal(pack.source?.setupFiles, 1);
  assert.equal(pack.source?.nonAcceptance, 16);
  assert.equal(pack.source?.commit, "50beefa6a49bd333efdf7dc96b3b855d10f4cabd");
  assert.deepEqual(
    pack.knownProductGaps?.map((gap) => [gap.sourcePath, gap.line]),
    [
      ["tests/web/auth/chat-ops/edit-own-message.spec.ts", 73],
      ["tests/web/auth/chat-ops/regenerate-after-delete.spec.ts", 74],
      ["tests/web/auth/chat-list/chat-delete.spec.ts", 184],
      ["tests/web/auth/chat-ops/new-chat-focus.spec.ts", 34],
    ],
  );
  assert.deepEqual(pack.heavyFixtures, [
    {
      sourcePath: "tests/web/auth/folders/folder-upload-limits.spec.ts",
      line: 113,
      tempFilePrefix: "e2e-nb-oversize-",
      bytes: 101 * 1024 * 1024,
      reason: "Тест создаёт временный файл 101 MiB и удаляет его в finally.",
    },
  ]);
  const mutated = resolveTestPack({ id: "maracuya" });
  mutated.knownProductGaps?.pop();
  assert.equal(resolveTestPack({ id: "maracuya" }).knownProductGaps?.length, 4);
});

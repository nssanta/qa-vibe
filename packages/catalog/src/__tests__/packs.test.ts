import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listTestPacks,
  resolveTestPacks,
  stepTemplatesForPacks,
} from "../packs.js";

test("generic-web включает универсальные upload/logout и не включает Maracuya chat", () => {
  const types = stepTemplatesForPacks([
    { id: "generic-web", version: "1" },
  ]).map((template) => template.type);
  assert.ok(types.includes("upload_file"));
  assert.ok(types.includes("logout"));
  assert.ok(!types.includes("chat_ask"));
  assert.ok(!types.includes("login_email_code"));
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
    listTestPacks().find((pack) => pack.id === "maracuya")?.source
      ?.acceptanceTests,
    198,
  );
});

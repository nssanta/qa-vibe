/**
 * Юнит-тесты `materializeSession` (задача #18): проверяем, что `projectId`
 * прогона доходит до источника сессий (Vault.getSession) наравне с
 * email/name — сама скоуп-логика по проекту живёт в Vault (см. vault.test.ts),
 * здесь — только корректность проброса параметров через сигнатуру.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  materializeSession,
  type SessionSource,
} from "../runner/sessionMaterialize.js";

/** Фейковый источник сессий: записывает аргументы вызова, отдаёт заданный storageState. */
function fakeSource(result: string | null): {
  source: SessionSource;
  calls: Array<{
    env: string;
    role: string;
    email?: string;
    name?: string;
    projectId?: string;
  }>;
} {
  const calls: Array<{
    env: string;
    role: string;
    email?: string;
    name?: string;
    projectId?: string;
  }> = [];
  return {
    calls,
    source: {
      async getSession(env, role, email, name, projectId) {
        calls.push({ env, role, email, name, projectId });
        return result;
      },
    },
  };
}

test("materializeSession: пробрасывает projectId в source.getSession наравне с email/name", async () => {
  const { source, calls } = fakeSource(
    JSON.stringify({ cookies: [], origins: [] }),
  );
  const result = await materializeSession(
    source,
    "dev",
    "user",
    "u@x.io",
    "second",
    "proj-a",
  );
  assert.ok(result);
  assert.deepEqual(calls, [
    {
      env: "dev",
      role: "user",
      email: "u@x.io",
      name: "second",
      projectId: "proj-a",
    },
  ]);
  const written = await readFile(result!.path, "utf8");
  assert.equal(written, JSON.stringify({ cookies: [], origins: [] }));
  await result!.cleanup();
});

test("materializeSession: projectId не задан ⇒ вызывается как undefined (обратная совместимость)", async () => {
  const { source, calls } = fakeSource(JSON.stringify({ cookies: [] }));
  const result = await materializeSession(source, "dev", "user");
  assert.ok(result);
  assert.deepEqual(calls, [
    {
      env: "dev",
      role: "user",
      email: undefined,
      name: undefined,
      projectId: undefined,
    },
  ]);
  await result!.cleanup();
});

test("materializeSession: источник вернул null (сессии нет) ⇒ null, файл не создаётся", async () => {
  const { source } = fakeSource(null);
  const result = await materializeSession(
    source,
    "dev",
    "user",
    "u@x.io",
    undefined,
    "proj-b",
  );
  assert.equal(result, null);
});

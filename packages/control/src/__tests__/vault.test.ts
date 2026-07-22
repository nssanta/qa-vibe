import { test } from "node:test";
import assert from "node:assert/strict";
import type { Store } from "../store/mongo.js";
import {
  decrypt,
  encrypt,
  isKeyConfigured,
  maskSecret,
} from "../vault/crypto.js";
import { Vault } from "../vault/vault.js";
import { FakeCollection } from "./fakeMongo.js";

/** Тестовый ключ: 64 hex-символа = 32 байта. */
const KEY = "0".repeat(64);

// ── crypto ─────────────────────────────────────────────────────────────────────

test("crypto: encrypt→decrypt roundtrip", () => {
  const blob = encrypt("s3cr3t-пароль", KEY);
  assert.match(blob, /^v1:/);
  assert.notEqual(blob, "s3cr3t-пароль");
  assert.equal(decrypt(blob, KEY), "s3cr3t-пароль");
});

test("crypto: повреждённый blob и неверный формат бросают", () => {
  const blob = encrypt("hello", KEY);
  const parts = blob.split(":");
  // Портим ciphertext — GCM-тег не сойдётся.
  const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${Buffer.from("xxxx").toString("base64")}`;
  assert.throws(() => decrypt(tampered, KEY));
  // Неверный формат.
  assert.throws(() => decrypt("garbage", KEY));
  assert.throws(() => decrypt("v2:a:b:c", KEY));
});

test("crypto: невалидный ключ бросает", () => {
  assert.equal(isKeyConfigured(KEY), true);
  assert.equal(isKeyConfigured("short"), false);
  assert.equal(isKeyConfigured(""), false);
  assert.throws(() => encrypt("x", "short"));
});

test("crypto: maskSecret — только длина, символы секрета не раскрываются", () => {
  assert.equal(maskSecret("password"), "••• (8 симв.)");
  assert.equal(maskSecret(""), "");
  assert.ok(
    !maskSecret("password").includes("pa"),
    "маска не должна содержать символы секрета",
  );
});

// ── Vault ──────────────────────────────────────────────────────────────────────

/** Собирает Vault поверх in-memory коллекций. */
function makeVault(key: string): {
  vault: Vault;
  accounts: FakeCollection;
  sessions: FakeCollection;
} {
  const accounts = new FakeCollection();
  const sessions = new FakeCollection();
  const store = {
    vaultAccounts: accounts,
    vaultSessions: sessions,
  } as unknown as Store;
  return { vault: new Vault(store, key), accounts, sessions };
}

test("vault: непустой невалидный ключ — ошибка конструктора", () => {
  assert.throws(() => makeVault("not-hex"));
});

test("vault (encrypted): секрет шифруется на диске, читается расшифрованным, маскируется в списке", async () => {
  const { vault, accounts } = makeVault(KEY);
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "u@x.io",
    secret: "p@ss",
    note: "n",
  });

  // На «диске» — зашифровано.
  assert.match(String(accounts.docs[0]?.secretEnc), /^v1:/);
  // Раскрытие для раннера.
  assert.equal(await vault.getAccountSecret("dev", "user", "u@x.io"), "p@ss");
  // Список — только маски.
  const list = await vault.listAccounts();
  assert.equal(list.length, 1);
  assert.equal(list[0]?.secretMask, "••• (4 симв.)");
  assert.equal(list[0]?.email, "u@x.io");
});

test("vault (open mode): пустой ключ хранит секрет как есть", async () => {
  const { vault, accounts } = makeVault("");
  await vault.upsertAccount({
    env: "local",
    role: "admin",
    email: "a@x.io",
    secret: "raw",
  });
  assert.equal(accounts.docs[0]?.secretEnc, "raw");
  assert.equal(await vault.getAccountSecret("local", "admin", "a@x.io"), "raw");
});

test("vault: upsert без secret не затирает пароль", async () => {
  const { vault } = makeVault(KEY);
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "u@x.io",
    secret: "keepme",
  });
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "u@x.io",
    note: "updated",
  });
  assert.equal(await vault.getAccountSecret("dev", "user", "u@x.io"), "keepme");
});

test("vault: сессии — save/get/list/invalidate/delete", async () => {
  const { vault, sessions } = makeVault(KEY);
  const state = JSON.stringify({ cookies: [], origins: [] });
  const id = await vault.saveSession("dev", "user", "u@x.io", state);
  assert.ok(id);

  // Зашифровано на диске, расшифровано при чтении.
  assert.match(String(sessions.docs[0]?.storageStateEnc), /^v1:/);
  assert.equal(await vault.getSession("dev", "user"), state);

  // Метаданные без содержимого.
  const meta = await vault.listSessions();
  assert.equal(meta.length, 1);
  assert.equal(meta[0]?.email, "u@x.io");
  assert.ok(!("storageStateEnc" in (meta[0] ?? {})));

  // Инвалидация исключает из getSession.
  assert.equal(await vault.markSessionInvalid(id), true);
  assert.equal(await vault.getSession("dev", "user"), null);

  // Удаление.
  assert.equal(await vault.deleteSession(id), true);
  assert.equal(sessions.docs.length, 0);
});

test("vault: getSessionStorageById/markSessionProbeOk — пробинг живости сессии", async () => {
  const { vault, sessions } = makeVault(KEY);
  const state = JSON.stringify({ cookies: [{ name: "maracuya_session", value: "t" }] });
  const id = await vault.saveSession("dev", "user", "u@x.io", state, {
    name: "second",
    label: "Второй",
    authMethod: "password",
    service: "maracuya-web",
    expiresAt: new Date("2030-01-01"),
    domains: ["chat.maracuya.dev"],
  });

  // Расшифрованный storageState + метаданные по id.
  const meta = await vault.getSessionStorageById(id);
  assert.equal(meta?.env, "dev");
  assert.equal(meta?.role, "user");
  assert.equal(meta?.email, "u@x.io");
  assert.equal(meta?.storageState, state);

  // Невалидный/несуществующий id → null.
  assert.equal(await vault.getSessionStorageById("not-an-id"), null);

  // Проброшенные поля именованной сессии видны в listSessions.
  const listed = await vault.listSessions();
  assert.equal(listed[0]?.name, "second");
  assert.equal(listed[0]?.label, "Второй");
  assert.equal(listed[0]?.authMethod, "password");
  assert.equal(listed[0]?.service, "maracuya-web");
  assert.deepEqual(listed[0]?.domains, ["chat.maracuya.dev"]);

  // Успешный пробинг — обновляет lastProbeAt/lastOkAt, снимает invalid.
  await vault.markSessionInvalid(id);
  assert.equal(sessions.docs[0]?.invalid, true);
  assert.equal(await vault.markSessionProbeOk(id), true);
  assert.equal(sessions.docs[0]?.invalid, false);
  assert.ok(sessions.docs[0]?.lastProbeAt instanceof Date);
  assert.ok(sessions.docs[0]?.lastOkAt instanceof Date);

  // Невалидный id → false, ничего не трогает.
  assert.equal(await vault.markSessionProbeOk("not-an-id"), false);
});

test("vault: upsertAccount пробрасывает расширенные поля менеджера сессий", async () => {
  const { vault, accounts } = makeVault(KEY);
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "u@x.io",
    secret: "p@ss",
    service: "maracuya-web",
    plan: "pro",
    groupId: "507f1f77bcf86cd799439011",
    label: "Основной QA",
    authMethod: "password",
    status: "active",
  });
  const doc = accounts.docs[0];
  assert.equal(doc?.service, "maracuya-web");
  assert.equal(doc?.plan, "pro");
  assert.equal(doc?.groupId, "507f1f77bcf86cd799439011");
  assert.equal(doc?.label, "Основной QA");
  assert.equal(doc?.authMethod, "password");
  assert.equal(doc?.status, "active");

  const list = await vault.listAccounts();
  assert.equal(list[0]?.plan, "pro");
  assert.equal(list[0]?.label, "Основной QA");
});

test("vault: getSession(env, role, email, name) сужает выбор до именованной сессии", async () => {
  const { vault } = makeVault(KEY);
  const main = JSON.stringify({ who: "main" });
  const second = JSON.stringify({ who: "second" });
  await vault.saveSession("dev", "user", "u@x.io", main);
  await vault.saveSession("dev", "user", "u@x.io", second, { name: "second" });

  assert.equal(await vault.getSession("dev", "user", "u@x.io", ""), main);
  assert.equal(
    await vault.getSession("dev", "user", "u@x.io", "second"),
    second,
  );
  // name не задан → прежнее поведение (последняя валидная среди всех).
  assert.ok(await vault.getSession("dev", "user", "u@x.io"));
});

test("vault: getSession с email выбирает сессию ИМЕННО этого аккаунта (мульти-аккаунт)", async () => {
  const { vault } = makeVault(KEY);
  const stateA = JSON.stringify({ who: "a" });
  const stateB = JSON.stringify({ who: "b" });
  // Два аккаунта одной (env, role), но разные email.
  await vault.saveSession("dev", "user", "a@x.io", stateA);
  await vault.saveSession("dev", "user", "b@x.io", stateB);

  // email задан → поднимается сессия ровно этого аккаунта.
  assert.equal(await vault.getSession("dev", "user", "a@x.io"), stateA);
  assert.equal(await vault.getSession("dev", "user", "b@x.io"), stateB);
  // Неизвестный email → null (чужую сессию НЕ подменяем).
  assert.equal(await vault.getSession("dev", "user", "nobody@x.io"), null);
  // Без email (и пустой email) → прежнее поведение: валидная по env+role (не null).
  assert.ok(await vault.getSession("dev", "user"));
  assert.ok(await vault.getSession("dev", "user", ""));
});

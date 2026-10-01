import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import {
  decrypt,
  encrypt,
  isKeyConfigured,
  maskSecret,
} from "../vault/crypto.js";
import { Vault } from "../vault/vault.js";
import { ensureDefaultProject } from "../store/projects.js";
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
  const state = JSON.stringify({
    cookies: [{ name: "maracuya_session", value: "t" }],
  });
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

// ── Проекты (задача #18): скоуп аккаунтов/сессий по проекту ────────────────────
// Стор ЗДЕСЬ ПОЛНЫЙ (projects/settings есть) — в отличие от makeVault() выше,
// где их нарочно нет (hasProjectSupport=false ⇒ весь скоуп — no-op, проверяет
// обратную совместимость «стор без проектов»). Ниже — обратная совместимость
// ДРУГОГО рода: стор ПОДДЕРЖИВАЕТ проекты, но старые (легаси) доки без
// projectId должны по-прежнему резолвиться под ДЕФОЛТНЫМ проектом.

/** Стор с vaultAccounts/vaultSessions + projects/settings (для тестов скоупа). */
function makeProjectStore(): {
  store: Store;
  accounts: FakeCollection;
  sessions: FakeCollection;
  projects: FakeCollection;
  settings: FakeCollection;
} {
  const accounts = new FakeCollection();
  const sessions = new FakeCollection();
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const store = {
    vaultAccounts: accounts,
    vaultSessions: sessions,
    projects,
    settings,
  } as unknown as Store;
  return { store, accounts, sessions, projects, settings };
}

/** Переключает активный проект (settings._id:"active") на заданный id. */
async function activateProject(store: Store, projectId: string): Promise<void> {
  await store.settings.updateOne(
    { _id: "active" },
    { $set: { projectId } },
    { upsert: true },
  );
}

test("vault: upsertAccount/listAccounts/deleteAccount скоупятся по активному проекту — легаси (без projectId) виден под дефолтным, чужой проект скрыт", async () => {
  const { store, accounts } = makeProjectStore();
  const vault = new Vault(store, KEY);
  const def = await ensureDefaultProject(store);

  // Легаси-аккаунт — как ДО этого фикса, без поля projectId вовсе.
  accounts.docs.push({
    _id: new ObjectId(),
    env: "dev",
    role: "user",
    email: "legacy@x.io",
    updatedAt: new Date(),
  });

  // Дефолтный проект активен по умолчанию — легаси-аккаунт виден.
  const listDefault = await vault.listAccounts();
  assert.equal(listDefault.length, 1);
  assert.equal(listDefault[0]?.email, "legacy@x.io");
  assert.ok(listDefault[0]?.id, "id аккаунта проброшен (нужен для copy)");

  // Заводим и активируем ДРУГОЙ проект.
  const otherId = new ObjectId();
  await store.projects.insertOne({
    _id: otherId,
    name: "other",
    createdAt: new Date(),
    targets: [],
  });
  await activateProject(store, String(otherId));

  // Под другим проектом легаси-аккаунт больше не виден.
  assert.equal((await vault.listAccounts()).length, 0);

  // Создаём аккаунт ПОД этим (активным) проектом.
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "b@x.io",
    secret: "s",
  });
  const otherAccountDoc = accounts.docs.find((d) => d.email === "b@x.io");
  assert.equal(
    otherAccountDoc?.projectId,
    String(otherId),
    "новый аккаунт штампуется ЯВНЫМ projectId активного проекта (как у custom_scenarios/scenario_groups)",
  );
  const listOther = await vault.listAccounts();
  assert.equal(listOther.length, 1);
  assert.equal(listOther[0]?.email, "b@x.io");

  // Возврат на дефолтный проект — снова виден ТОЛЬКО легаси-аккаунт.
  await activateProject(store, String(def._id));
  const listBack = await vault.listAccounts();
  assert.equal(listBack.length, 1);
  assert.equal(listBack[0]?.email, "legacy@x.io");

  // deleteAccount под ДЕФОЛТНЫМ проектом не должен задеть чужой "b@x.io".
  assert.equal(await vault.deleteAccount("dev", "user", "b@x.io"), false);
  assert.equal(accounts.docs.length, 2, "аккаунт другого проекта уцелел");

  // deleteAccount легаси-аккаунта под дефолтным — успешен.
  assert.equal(await vault.deleteAccount("dev", "user", "legacy@x.io"), true);
  assert.equal(accounts.docs.length, 1);
});

test("vault: одинаковый (env,role,email) в РАЗНЫХ проектах — оба существуют независимо (compound-индекс env+role+email+projectId)", async () => {
  const { store, accounts } = makeProjectStore();
  const vault = new Vault(store, KEY);
  const def = await ensureDefaultProject(store);

  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "shared@x.io",
    secret: "def-pass",
  });

  const otherId = new ObjectId();
  await store.projects.insertOne({
    _id: otherId,
    name: "other",
    createdAt: new Date(),
    targets: [],
  });
  await activateProject(store, String(otherId));
  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "shared@x.io",
    secret: "other-pass",
  });

  assert.equal(
    accounts.docs.length,
    2,
    "два независимых документа — тот же email, разные проекты",
  );
  // getAccountSecret(...,projectId) — ЯВНЫЙ projectId корректно резолвит
  // именно нужный документ (без projectId метод НЕ скоупит вовсе — см.
  // getAccountSecret, отдельный тест ниже проверяет ИМЕННО это).
  assert.equal(
    await vault.getAccountSecret("dev", "user", "shared@x.io", String(otherId)),
    "other-pass",
  );
  assert.equal(
    await vault.getAccountSecret("dev", "user", "shared@x.io", String(def._id)),
    "def-pass",
  );

  // deleteAccount под "other" удаляет ТОЛЬКО его документ.
  assert.equal(await vault.deleteAccount("dev", "user", "shared@x.io"), true);
  assert.equal(accounts.docs.length, 1);
  assert.equal(accounts.docs[0]?.projectId, String(def._id));

  // Аккаунт дефолтного проекта уцелел и по-прежнему резолвится под ним.
  await activateProject(store, String(def._id));
  assert.equal(
    await vault.getAccountSecret("dev", "user", "shared@x.io", String(def._id)),
    "def-pass",
  );
});

test("КРИТИЧНО (задача #18, сейф-мандат): getSession(...,projectId=дефолтный) резолвит ЛЕГАСИ сессию БЕЗ projectId — прогон в дефолтном проекте не теряет старые сессии", async () => {
  const { store, sessions } = makeProjectStore();
  const vault = new Vault(store, KEY);
  const def = await ensureDefaultProject(store);

  const state = JSON.stringify({ who: "legacy" });
  // Легаси-сессия — как ДО этого фикса, без поля projectId вовсе.
  sessions.docs.push({
    _id: new ObjectId(),
    env: "dev",
    role: "user",
    email: "u@x.io",
    name: "",
    storageStateEnc: state,
    createdAt: new Date(),
  });

  // Раннер резолвит сессию прогона, чей RunDoc.projectId === дефолтный проект.
  const resolved = await vault.getSession(
    "dev",
    "user",
    "u@x.io",
    undefined,
    String(def._id),
  );
  assert.equal(
    resolved,
    state,
    "run в дефолтном проекте ДОЛЖЕН резолвить легаси (без projectId) сессию",
  );
});

test("КРИТИЧНО (задача #18): run в проекте B НЕ видит сессию/аккаунт проекта A — изоляция по RunDoc.projectId", async () => {
  const { store, sessions } = makeProjectStore();
  const vault = new Vault(store, KEY);
  await ensureDefaultProject(store);

  const projectA = new ObjectId().toHexString();
  const projectB = new ObjectId().toHexString();
  const stateA = JSON.stringify({ who: "a" });

  sessions.docs.push({
    _id: new ObjectId(),
    env: "dev",
    role: "user",
    email: "u@x.io",
    name: "",
    storageStateEnc: stateA,
    createdAt: new Date(),
    projectId: projectA,
  });

  // run в проекте A резолвит свою сессию.
  assert.equal(
    await vault.getSession("dev", "user", "u@x.io", undefined, projectA),
    stateA,
  );
  // run в проекте B (тот же env/role/email!) НЕ должен увидеть сессию проекта A.
  assert.equal(
    await vault.getSession("dev", "user", "u@x.io", undefined, projectB),
    null,
  );
});

test("vault: getSession БЕЗ projectId — вообще без скоупа (буквально прежнее поведение, легаси-прогон без RunDoc.projectId)", async () => {
  const { store, sessions } = makeProjectStore();
  const vault = new Vault(store, KEY);
  await ensureDefaultProject(store);

  const projectA = new ObjectId().toHexString();
  const state = JSON.stringify({ who: "a" });
  sessions.docs.push({
    _id: new ObjectId(),
    env: "dev",
    role: "user",
    email: "u@x.io",
    name: "",
    storageStateEnc: state,
    createdAt: new Date(),
    projectId: projectA, // явно НЕ дефолтный и не активный
  });

  // projectId не передан вовсе ⇒ находит сессию НЕЗАВИСИМО от того, какому
  // проекту она принадлежит (см. Vault.getSession — «не задан ⇒ без скоупа»).
  assert.equal(await vault.getSession("dev", "user", "u@x.io"), state);
});

test("copyAccountToProject: дублирует аккаунт + все его сессии в целевой проект (секрет/storageState — как есть, без расшифровки)", async () => {
  const { store, accounts, sessions } = makeProjectStore();
  const vault = new Vault(store, KEY);
  await ensureDefaultProject(store);

  await vault.upsertAccount({
    env: "dev",
    role: "user",
    email: "u@x.io",
    secret: "p@ss",
    label: "Основной",
  });
  await vault.saveSession(
    "dev",
    "user",
    "u@x.io",
    JSON.stringify({ who: "main" }),
  );
  await vault.saveSession(
    "dev",
    "user",
    "u@x.io",
    JSON.stringify({ who: "second" }),
    { name: "second" },
  );

  const src = (await vault.listAccounts())[0]!;
  assert.ok(src.id);
  const srcDoc = accounts.docs.find((d) => String(d._id) === src.id)!;

  const toProjectId = new ObjectId();
  await store.projects.insertOne({
    _id: toProjectId,
    name: "target",
    createdAt: new Date(),
    targets: [],
  });

  const result = await vault.copyAccountToProject(src.id, String(toProjectId));
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.copiedSessions, 2);

  const copiedAccount = accounts.docs.find(
    (d) => d.projectId === String(toProjectId),
  );
  assert.ok(copiedAccount);
  assert.equal(copiedAccount?.email, "u@x.io");
  assert.equal(
    copiedAccount?.secretEnc,
    srcDoc.secretEnc,
    "секрет скопирован КАК ЕСТЬ (тот же ciphertext, без расшифровки/повторного шифрования)",
  );
  assert.equal(
    accounts.docs.filter((d) => d.email === "u@x.io").length,
    2,
    "исходный аккаунт НЕ тронут (копия — отдельный документ)",
  );

  const copiedSessions = sessions.docs.filter(
    (d) => d.projectId === String(toProjectId),
  );
  assert.equal(copiedSessions.length, 2);

  // Повторное копирование того же аккаунта в тот же проект — конфликт.
  const conflict = await vault.copyAccountToProject(
    src.id,
    String(toProjectId),
  );
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.error, "conflict");

  // Несуществующий id аккаунта — not-found.
  const notFound = await vault.copyAccountToProject(
    new ObjectId().toHexString(),
    String(toProjectId),
  );
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.error, "not-found");
});

test("vault session ID reads, probe mutations, and deletions are project-scoped", async () => {
  const { store, sessions, projects } = makeProjectStore();
  const def = await ensureDefaultProject(store);
  const vault = new Vault(store, KEY);
  const id = await vault.saveSession(
    "local",
    "user",
    "fixture@example.test",
    '{"cookies":[],"origins":[]}',
  );
  const { insertedId: otherId } = await projects.insertOne({
    name: "Other",
    targets: [],
    createdAt: new Date(),
  });
  await activateProject(store, String(otherId));
  assert.equal(await vault.getSessionStorageById(id), null);
  assert.equal(await vault.markSessionInvalid(id), false);
  assert.equal(await vault.markSessionProbeOk(id), false);
  assert.equal(await vault.deleteSession(id), false);
  assert.equal(sessions.docs.length, 1);
  assert.equal(sessions.docs[0]?.invalid, false);
  assert.equal(sessions.docs[0]?.lastProbeAt, undefined);
  await activateProject(store, String(def._id));
  assert.ok(await vault.getSessionStorageById(id));
  assert.equal(await vault.markSessionInvalid(id), true);
  assert.equal(await vault.markSessionProbeOk(id), true);
  assert.equal(await vault.deleteSession(id), true);
});

test("vault account copy cannot select an account from another active project", async () => {
  const { store, accounts, projects } = makeProjectStore();
  const def = await ensureDefaultProject(store);
  const vault = new Vault(store, KEY);
  await vault.upsertAccount({
    env: "local",
    role: "user",
    email: "fixture@example.test",
    secret: "fixture-only",
  });
  const accountId = String(accounts.docs[0]!._id);
  const { insertedId: otherId } = await projects.insertOne({
    name: "Other",
    targets: [],
    createdAt: new Date(),
  });
  await activateProject(store, String(otherId));
  assert.deepEqual(
    await vault.copyAccountToProject(accountId, String(otherId)),
    { ok: false, error: "not-found" },
  );
  assert.equal(accounts.docs.length, 1);
  await activateProject(store, String(def._id));
  assert.equal(
    (await vault.copyAccountToProject(accountId, String(otherId))).ok,
    true,
  );
  assert.equal(accounts.docs.length, 2);
});

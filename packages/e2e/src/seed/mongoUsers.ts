import { Int32, MongoClient } from "mongodb";
import type { SeedTargets, SeedUserInput, SeededUserResult } from "./types";

/**
 * Имя базы и коллекции пользователей в MongoDB api-gateway.
 * Соответствуют константам Go-эталона (usersDB/usersColl в
 * api-gateway/test/integration/e2e_helpers_test.go).
 */
const USERS_DB = "users_db";
const USERS_COLL = "users";

/**
 * Роль обычного пользователя. В Go это UserRole=1 (int32), записывается как
 * NumberInt(1). Храним через bson `Int32`, чтобы тип в документе совпадал с
 * Go-эталоном (int32, а не double).
 * Источник: api-gateway/internal/domain/user.go (UserRoleUser = 1),
 * e2e_helpers_test.go:98 (role: NumberInt(1)).
 */
const USER_ROLE_USER = 1;

/**
 * Каноничный вид документа users_db.users.
 * `role` — bson Int32; даты — JS Date.
 */
export interface UserDocument {
  email: string;
  password_hash: string;
  role: Int32;
  is_active: boolean;
  is_email_verified: boolean;
  is_first_time: boolean;
  created_at: Date;
  updated_at: Date;
  /** Не входит в схему шлюза; присутствует только если явно передано имя. */
  name?: string;
}

/**
 * Строит документ предверифицированного пользователя, 1-в-1 с Go-эталоном
 * (seedVerifiedUser в e2e_helpers_test.go:82-117):
 *   email, password_hash, role=NumberInt(1), is_active=true,
 *   is_email_verified=true, is_first_time=false, created_at, updated_at.
 *
 * Bson-теги полей — из api-gateway/internal/domain/user.go.
 *
 * @param input - email, готовый bcrypt-хеш и необязательное имя.
 * @param input.email - адрес пользователя.
 * @param input.passwordHash - bcrypt-хеш пароля.
 * @param input.name - необязательное имя (в схеме шлюза поля нет; добавляется
 *   только если передано).
 * @param input.now - момент времени для created_at/updated_at (для
 *   детерминированных тестов); по умолчанию текущее время.
 * @returns Документ пользователя, готовый к вставке.
 */
export function buildUserDocument(input: {
  email: string;
  passwordHash: string;
  name?: string;
  now?: Date;
}): UserDocument {
  const now = input.now ?? new Date();
  const doc: UserDocument = {
    email: input.email,
    password_hash: input.passwordHash,
    role: new Int32(USER_ROLE_USER),
    is_active: true,
    is_email_verified: true,
    is_first_time: false,
    created_at: now,
    updated_at: now,
  };
  if (input.name !== undefined && input.name !== "") {
    doc.name = input.name;
  }
  return doc;
}

// --- Ленивое соединение: один MongoClient на URI, кеш на уровне модуля --------

/** Кеш промисов подключения по строке URI (один клиент на процесс на URI). */
const clientCache = new Map<string, Promise<MongoClient>>();

/**
 * Возвращает подключённый MongoClient для URI, создавая его при первом обращении.
 *
 * @param uri - строка подключения к MongoDB.
 * @returns Подключённый клиент.
 */
async function getClient(uri: string): Promise<MongoClient> {
  let pending = clientCache.get(uri);
  if (!pending) {
    pending = new MongoClient(uri).connect();
    clientCache.set(uri, pending);
  }
  return pending;
}

/**
 * Закрывает все открытые соединения сидинга. Вызывать в teardown тестового
 * прогона, иначе процесс не завершится из-за живых сокетов.
 *
 * @returns Промис, который резолвится после закрытия всех клиентов.
 */
export async function closeSeedConnections(): Promise<void> {
  const pending = [...clientCache.values()];
  clientCache.clear();
  await Promise.all(
    pending.map((p) => p.then((c) => c.close()).catch(() => undefined)),
  );
}

/**
 * Извлекает mongoUri из targets или бросает понятную ошибку.
 *
 * @param targets - точки подключения.
 * @returns Строку подключения к MongoDB.
 */
function requireMongoUri(targets: SeedTargets): string {
  const uri = targets.mongoUri?.trim();
  if (!uri) {
    throw new Error(
      "seed/mongoUsers: targets.mongoUri is required for Mongo seeding",
    );
  }
  return uri;
}

/**
 * Определяет bcrypt-хеш пароля: берёт готовый `passwordHash`, иначе хеширует
 * `password` через переданный `hasher`. Если ни того, ни другого нет — бросает
 * ошибку с пояснением, что шлюз хранит именно bcrypt.
 *
 * @param input - входные данные пользователя.
 * @returns Bcrypt-совместимый хеш пароля.
 */
async function resolvePasswordHash(input: SeedUserInput): Promise<string> {
  if (input.passwordHash) {
    return input.passwordHash;
  }
  if (input.hasher) {
    return input.hasher.hash(input.password);
  }
  throw new Error(
    "seed/mongoUsers: password hash required. api-gateway stores bcrypt hashes " +
      "(golang.org/x/crypto/bcrypt). Node stdlib has no bcrypt — pass " +
      "input.passwordHash (a precomputed bcrypt hash) or input.hasher " +
      "(e.g. a bcryptjs wrapper).",
  );
}

/**
 * Upsert предверифицированного пользователя в users_db.users. Ключ upsert —
 * email. При повторном сидинге created_at сохраняется ($setOnInsert),
 * updated_at обновляется. Документ неотличим от создаваемого Go-хелпером.
 *
 * @param targets - точки подключения (нужен mongoUri).
 * @param input - email, пароль/хеш, необязательное имя.
 * @returns { userId } — hex ObjectID документа.
 */
export async function seedVerifiedUser(
  targets: SeedTargets,
  input: SeedUserInput,
): Promise<SeededUserResult> {
  const uri = requireMongoUri(targets);
  const passwordHash = await resolvePasswordHash(input);
  const { created_at, ...rest } = buildUserDocument({
    email: input.email,
    passwordHash,
    name: input.name,
  });

  const client = await getClient(uri);
  const coll = client.db(USERS_DB).collection(USERS_COLL);
  const doc = await coll.findOneAndUpdate(
    { email: input.email },
    { $set: rest, $setOnInsert: { created_at } },
    { upsert: true, returnDocument: "after" },
  );
  if (!doc?._id) {
    throw new Error(
      `seedVerifiedUser: upsert returned no document for ${input.email}`,
    );
  }
  return { userId: doc._id.toString() };
}

/**
 * Читает verification_code пользователя (для passwordless-логина по коду).
 *
 * @param targets - точки подключения (нужен mongoUri).
 * @param email - адрес пользователя.
 * @returns Код подтверждения либо null, если его нет.
 */
export async function readVerificationCode(
  targets: SeedTargets,
  email: string,
): Promise<string | null> {
  const client = await getClient(requireMongoUri(targets));
  const doc = await client
    .db(USERS_DB)
    .collection<{ verification_code?: string }>(USERS_COLL)
    .findOne({ email }, { projection: { verification_code: 1 } });
  const code = doc?.verification_code;
  return typeof code === "string" && code !== "" ? code : null;
}

/**
 * Удаляет пользователя по email (cleanup после теста).
 *
 * @param targets - точки подключения (нужен mongoUri).
 * @param email - адрес пользователя.
 * @returns Число удалённых документов (0 или 1).
 */
export async function deleteUserByEmail(
  targets: SeedTargets,
  email: string,
): Promise<number> {
  const client = await getClient(requireMongoUri(targets));
  const res = await client
    .db(USERS_DB)
    .collection(USERS_COLL)
    .deleteOne({ email });
  return res.deletedCount ?? 0;
}

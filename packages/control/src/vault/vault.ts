import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import type {
  VaultAccountDoc,
  VaultRole,
  VaultSessionDoc,
} from "../store/types.js";
import { decrypt, encrypt, isKeyConfigured, maskSecret } from "./crypto.js";
import { log } from "../log.js";

/** Аккаунт с замаскированным секретом (для отдачи наружу). */
export interface MaskedAccount {
  env: string;
  role: VaultRole;
  email: string;
  /** Маска пароля (первые 2 + '…' + длина) или null, если пароль не задан. */
  secretMask: string | null;
  note?: string;
  updatedAt: Date;
}

/** Метаданные сессии без содержимого storageState. */
export interface SessionMeta {
  id: string;
  env: string;
  role: VaultRole;
  email: string;
  createdAt: Date;
  lastOkAt?: Date;
  invalid?: boolean;
}

/**
 * Хранилище тестовых аккаунтов и сессий Playwright.
 *
 * Секреты шифруются AES-256-GCM ключом из env QA_VAULT_KEY. При пустом ключе
 * vault работает в открытом режиме (значения хранятся как есть) — только для
 * локальной разработки, с предупреждением в логе. Непустой, но невалидный ключ
 * считается ошибкой конфигурации.
 */
export class Vault {
  private readonly enabled: boolean;

  constructor(
    private readonly store: Store,
    private readonly key: string,
  ) {
    if (key === "") {
      this.enabled = false;
      log.warn(
        "vault: QA_VAULT_KEY не задан — секреты в открытом виде (только для локалки)",
      );
    } else if (!isKeyConfigured(key)) {
      throw new Error(
        "vault: QA_VAULT_KEY задан, но должен быть 64 hex-символа (32 байта)",
      );
    } else {
      this.enabled = true;
    }
  }

  /** Шифрует значение (или возвращает как есть в открытом режиме). */
  private seal(plain: string): string {
    return this.enabled ? encrypt(plain, this.key) : plain;
  }

  /** Расшифровывает значение; открытый текст (без префикса v1:) возвращается как есть. */
  private open(blob: string): string {
    return this.enabled && blob.startsWith("v1:")
      ? decrypt(blob, this.key)
      : blob;
  }

  /**
   * Создаёт/обновляет аккаунт (уникален по env+role+email). Пароль обновляется,
   * только если передан secret.
   *
   * @param input env, role, email, опциональные secret и note.
   */
  async upsertAccount(input: {
    env: string;
    role: VaultRole;
    email: string;
    secret?: string;
    note?: string;
  }): Promise<void> {
    await this.store.vaultAccounts.updateOne(
      { env: input.env, role: input.role, email: input.email },
      {
        $set: {
          updatedAt: new Date(),
          ...(input.secret !== undefined
            ? { secretEnc: this.seal(input.secret) }
            : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
        },
      },
      { upsert: true },
    );
  }

  /**
   * Возвращает все аккаунты с ЗАМАСКИРОВАННЫМИ секретами.
   *
   * @returns Аккаунты с маской пароля.
   */
  async listAccounts(): Promise<MaskedAccount[]> {
    const docs = await this.store.vaultAccounts
      .find()
      .sort({ env: 1, role: 1, email: 1 })
      .toArray();
    return docs.map((d) => ({
      env: d.env,
      role: d.role,
      email: d.email,
      secretMask: d.secretEnc ? maskSecret(this.open(d.secretEnc)) : null,
      ...(d.note !== undefined ? { note: d.note } : {}),
      updatedAt: d.updatedAt,
    }));
  }

  /**
   * Возвращает расшифрованный пароль аккаунта (для внутреннего использования раннером).
   *
   * @returns Пароль или null, если аккаунт/пароль не найден.
   */
  async getAccountSecret(
    env: string,
    role: VaultRole,
    email: string,
  ): Promise<string | null> {
    const doc = await this.store.vaultAccounts.findOne({ env, role, email });
    if (!doc?.secretEnc) return null;
    return this.open(doc.secretEnc);
  }

  /**
   * Удаляет аккаунт по тройке env+role+email.
   *
   * @returns true, если аккаунт был удалён.
   */
  async deleteAccount(
    env: string,
    role: VaultRole,
    email: string,
  ): Promise<boolean> {
    const res = await this.store.vaultAccounts.deleteOne({ env, role, email });
    return res.deletedCount > 0;
  }

  /**
   * Сохраняет сессию (storageState Playwright), заменяя предыдущую для той же тройки.
   *
   * @param storageStateJson JSON storageState (строка).
   * @returns Идентификатор сохранённой сессии.
   */
  async saveSession(
    env: string,
    role: VaultRole,
    email: string,
    storageStateJson: string,
  ): Promise<string> {
    const now = new Date();
    const res = await this.store.vaultSessions.findOneAndUpdate(
      { env, role, email },
      {
        $set: {
          storageStateEnc: this.seal(storageStateJson),
          lastOkAt: now,
          invalid: false,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true, returnDocument: "after" },
    );
    return String(res?._id);
  }

  /**
   * Возвращает расшифрованный storageState валидной сессии для env+role.
   *
   * Если задан непустой `email` — ищется валидная сессия ИМЕННО этого аккаунта
   * (env+role+email); при её отсутствии возвращается null (чужую сессию не
   * подменяем — иначе прогон под выбранным аккаунтом молча уехал бы на другой).
   * Если `email` не задан (или пуст) — прежнее поведение: последняя валидная
   * сессия по env+role среди всех аккаунтов.
   *
   * @param env   Окружение сессии.
   * @param role  Роль аккаунта (user|admin).
   * @param email Email аккаунта (опционально); непустой сужает поиск до него.
   * @returns JSON storageState или null, если валидной сессии нет.
   */
  async getSession(
    env: string,
    role: VaultRole,
    email?: string,
  ): Promise<string | null> {
    const filter =
      email !== undefined && email !== ""
        ? { env, role, email, invalid: { $ne: true } }
        : { env, role, invalid: { $ne: true } };
    const doc = await this.store.vaultSessions
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(1)
      .next();
    if (!doc) return null;
    return this.open(doc.storageStateEnc);
  }

  /**
   * Метаданные всех сессий (без содержимого storageState).
   *
   * @returns Список метаданных.
   */
  async listSessions(): Promise<SessionMeta[]> {
    const docs = await this.store.vaultSessions
      .find({}, { projection: { storageStateEnc: 0 } })
      .sort({ env: 1, role: 1 })
      .toArray();
    return docs.map((d: VaultSessionDoc) => ({
      id: String(d._id),
      env: d.env,
      role: d.role,
      email: d.email,
      createdAt: d.createdAt,
      ...(d.lastOkAt !== undefined ? { lastOkAt: d.lastOkAt } : {}),
      ...(d.invalid !== undefined ? { invalid: d.invalid } : {}),
    }));
  }

  /**
   * Помечает сессию невалидной (протухла).
   *
   * @param id Идентификатор сессии.
   * @returns true, если документ найден и обновлён.
   */
  async markSessionInvalid(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await this.store.vaultSessions.updateOne(
      { _id: new ObjectId(id) },
      { $set: { invalid: true } },
    );
    return res.matchedCount > 0;
  }

  /**
   * Удаляет сессию по id.
   *
   * @param id Идентификатор сессии.
   * @returns true, если документ был удалён.
   */
  async deleteSession(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await this.store.vaultSessions.deleteOne({
      _id: new ObjectId(id),
    });
    return res.deletedCount > 0;
  }
}

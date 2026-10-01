import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import type {
  AccountGroupDoc,
  VaultAccountDoc,
  VaultAuthMethod,
  VaultOAuthProvider,
  VaultPlan,
  VaultRole,
  VaultSessionDoc,
} from "../store/types.js";
import { decrypt, encrypt, isKeyConfigured, maskSecret } from "./crypto.js";
import { log } from "../log.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
  isDuplicateKeyError,
  projectScopeFilter,
  resolveProjectScope,
} from "../store/projects.js";

/** Аккаунт с замаскированным секретом (для отдачи наружу). */
export interface MaskedAccount {
  /** Mongo _id аккаунта (строкой) — нужен для copy-в-проект (POST .../copy). */
  id: string;
  env: string;
  role: VaultRole;
  email: string;
  /** Маска пароля (первые 2 + '…' + длина) или null, если пароль не задан. */
  secretMask: string | null;
  note?: string;
  updatedAt: Date;
  // ── Метаданные менеджера сессий (опциональны; см. VaultAccountDoc) ──
  service?: string;
  plan?: VaultPlan;
  groupId?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  oauthProvider?: VaultOAuthProvider;
  status?: "active" | "disabled";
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
  // ── Метаданные менеджера сессий (опциональны; см. VaultSessionDoc) ──
  /** Имя сессии в рамках аккаунта; "" = основная. */
  name?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  service?: string;
  capturedAt?: Date;
  expiresAt?: Date;
  domains?: string[];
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
      // Безопасность: на проде хранить секреты открытым текстом ЗАПРЕЩЕНО —
      // fail-fast, а не тихий plaintext (дамп Mongo = все токены/сессии голыми).
      if ((process.env.QA_ENV ?? "").toLowerCase() === "prod") {
        throw new Error(
          "vault: QA_VAULT_KEY обязателен при QA_ENV=prod — пустой ключ означал бы хранение секретов открытым текстом",
        );
      }
      this.enabled = false;
      log.warn(
        "vault: QA_VAULT_KEY не задан — секреты в открытом виде (только для локалки/dev)",
      );
    } else if (!isKeyConfigured(key)) {
      throw new Error(
        "vault: QA_VAULT_KEY задан, но должен быть 64 hex-символа (32 байта)",
      );
    } else {
      this.enabled = true;
    }
  }

  /** Структурный статус для readiness; ключ и секреты наружу не возвращаются. */
  readiness(): { encrypted: boolean; mode: "encrypted" | "plaintext-local" } {
    return {
      encrypted: this.enabled,
      mode: this.enabled ? "encrypted" : "plaintext-local",
    };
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
   * Seal a non-account secret owned by the control plane (for example access
   * to a target's observability backend). The value is never logged or sent
   * through an HTTP response; this only centralizes the same vault envelope
   * used by account/session records.
   */
  sealOpaqueSecret(plain: string): string {
    return this.seal(plain);
  }

  /** Open an opaque secret only for a short-lived in-memory runtime adapter. */
  openOpaqueSecret(blob: string): string {
    return this.open(blob);
  }

  /**
   * Создаёт/обновляет аккаунт (уникален по env+role+email+projectId, см.
   * store/mongo.ts). Пароль обновляется, только если передан secret.
   *
   * Скоуп/штамп — ТЕКУЩИЙ активный проект (тот же идиома, что и у
   * custom_scenarios/scenario_groups, см. store/projects.ts): существующий
   * документ ищется в СКОУПЕ активного проекта ({@link activeProjectListFilter}
   * — легаси-доки без projectId видны/обновляемы под ДЕФОЛТНЫМ проектом), а
   * НОВЫЙ документ штампуется активным проектом ({@link activeProjectStamp}).
   * Стор без поддержки проектов (неполный тестовый мок) — оба no-op, поведение
   * идентично до-проектному.
   *
   * @param input env, role, email, опциональные secret и note.
   */
  async upsertAccount(input: {
    env: string;
    role: VaultRole;
    email: string;
    secret?: string;
    note?: string;
    service?: string;
    plan?: VaultPlan;
    groupId?: string;
    label?: string;
    authMethod?: VaultAuthMethod;
    oauthProvider?: VaultOAuthProvider;
    status?: "active" | "disabled";
  }): Promise<void> {
    // Обновляем только переданные поля (undefined не трогает существующее).
    const set: Partial<VaultAccountDoc> = { updatedAt: new Date() };
    if (input.secret !== undefined) set.secretEnc = this.seal(input.secret);
    if (input.note !== undefined) set.note = input.note;
    if (input.service !== undefined) set.service = input.service;
    if (input.plan !== undefined) set.plan = input.plan;
    if (input.groupId !== undefined) set.groupId = input.groupId;
    if (input.label !== undefined) set.label = input.label;
    if (input.authMethod !== undefined) set.authMethod = input.authMethod;
    if (input.oauthProvider !== undefined)
      set.oauthProvider = input.oauthProvider;
    if (input.status !== undefined) set.status = input.status;
    const scopeFilter = await activeProjectListFilter(this.store);
    const filter = {
      env: input.env,
      role: input.role,
      email: input.email,
      ...scopeFilter,
    };
    // Штамп projectId — ТОЛЬКО на вставке (см. $setOnInsert): апдейт
    // существующего легаси-документа (без projectId) НЕ проставляет его
    // задним числом — иначе простое редактирование пароля/заметки молча
    // "переносило" бы старый аккаунт под явный projectId дефолтного проекта.
    const stampProjectId = (await activeProjectStamp(this.store)).projectId;
    await this.store.vaultAccounts.updateOne(
      filter,
      {
        $set: set,
        ...(stampProjectId !== undefined
          ? { $setOnInsert: { projectId: stampProjectId } }
          : {}),
      },
      { upsert: true },
    );
  }

  /**
   * Возвращает все аккаунты с ЗАМАСКИРОВАННЫМИ секретами, В СКОУПЕ активного
   * проекта (легаси-доки без projectId видны под ДЕФОЛТНЫМ, см.
   * store/projects.ts).
   *
   * @returns Аккаунты с маской пароля.
   */
  async listAccounts(): Promise<MaskedAccount[]> {
    const scopeFilter = await activeProjectListFilter(this.store);
    const docs = await this.store.vaultAccounts
      .find(scopeFilter)
      .sort({ env: 1, role: 1, email: 1 })
      .toArray();
    return docs.map((d) => ({
      id: String(d._id),
      env: d.env,
      role: d.role,
      email: d.email,
      secretMask: d.secretEnc ? maskSecret(this.open(d.secretEnc)) : null,
      ...(d.note !== undefined ? { note: d.note } : {}),
      updatedAt: d.updatedAt,
      ...(d.service !== undefined ? { service: d.service } : {}),
      ...(d.plan !== undefined ? { plan: d.plan } : {}),
      ...(d.groupId !== undefined ? { groupId: d.groupId } : {}),
      ...(d.label !== undefined ? { label: d.label } : {}),
      ...(d.authMethod !== undefined ? { authMethod: d.authMethod } : {}),
      ...(d.oauthProvider !== undefined
        ? { oauthProvider: d.oauthProvider }
        : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
    }));
  }

  /**
   * Возвращает расшифрованный пароль аккаунта (для внутреннего использования
   * раннером/будущих сценариев захвата).
   *
   * `projectId` ОПЦИОНАЛЕН и, в отличие от прочих методов CRUD выше, не задан
   * ⇒ БЕЗ скоупа вовсе (не «текущий активный проект») — метод сегодня не имеет
   * production-вызывающих (см. runner.ts), поэтому дефолт максимально
   * консервативен: поведение существующих вызовов не меняется НИКАК. Явный
   * `projectId` (нужен раннеру/копированию) — скоуп ИМЕННО этого проекта
   * (легаси-доки без projectId — под ДЕФОЛТНЫМ, см. store/projects.ts).
   *
   * @returns Пароль или null, если аккаунт/пароль не найден.
   */
  async getAccountSecret(
    env: string,
    role: VaultRole,
    email: string,
    projectId?: string,
  ): Promise<string | null> {
    const filter: Record<string, unknown> = { env, role, email };
    if (projectId !== undefined) {
      const scope = await resolveProjectScope(this.store);
      if (scope) {
        Object.assign(
          filter,
          projectScopeFilter(projectId, scope.defaultProjectId),
        );
      }
    }
    const doc = await this.store.vaultAccounts.findOne(filter);
    if (!doc?.secretEnc) return null;
    return this.open(doc.secretEnc);
  }

  /**
   * Удаляет аккаунт по тройке env+role+email, В СКОУПЕ активного проекта
   * (см. upsertAccount) — иначе после перехода на compound-уникальность
   * (env,role,email,projectId) DELETE рисковал бы задеть одноимённый аккаунт
   * ЧУЖОГО проекта.
   *
   * @returns true, если аккаунт был удалён.
   */
  async deleteAccount(
    env: string,
    role: VaultRole,
    email: string,
  ): Promise<boolean> {
    const scopeFilter = await activeProjectListFilter(this.store);
    const res = await this.store.vaultAccounts.deleteOne({
      env,
      role,
      email,
      ...scopeFilter,
    });
    return res.deletedCount > 0;
  }

  /**
   * Копирует аккаунт (+ ВСЕ его сессии) в ДРУГОЙ проект — «поделиться без
   * общего пула» (решение владельца, задача #18 copy-to-project): проекты
   * изолированы (свой набор аккаунтов/тестов на целевой стенд), но явное
   * копирование между ними разрешено отдельным действием.
   *
   * Секреты/storageState копируются КАК ЕСТЬ (зашифрованный blob), без
   * расшифровки/повторного шифрования — copy не читает содержимое, только
   * клонирует документ. Целевой (env,role,email) уже занят В ЦЕЛЕВОМ
   * проекте ⇒ конфликт (не перезаписываем молча существующий там аккаунт);
   * то же — per-сессия (best-effort: конфликтующие по имени сессии просто
   * пропускаются, остальные копируются).
   *
   * @param id Идентификатор аккаунта-источника (Mongo _id, см. MaskedAccount.id).
   * @param toProjectId Id целевого проекта (строка ObjectId; существование
   *   проверяет вызывающий — см. http/routes/accounts.ts).
   * @returns Id нового аккаунта + число скопированных сессий, либо код ошибки
   *   ("not-found" — аккаунта нет/невалидный id, "conflict" — уже есть в
   *   целевом проекте).
   */
  async copyAccountToProject(
    id: string,
    toProjectId: string,
  ): Promise<
    | { ok: true; accountId: string; copiedSessions: number }
    | { ok: false; error: "not-found" | "conflict" }
  > {
    if (!ObjectId.isValid(id)) return { ok: false, error: "not-found" };
    const src = await this.store.vaultAccounts.findOne({
      _id: new ObjectId(id),
      ...(await activeProjectListFilter(this.store)),
    });
    if (!src) return { ok: false, error: "not-found" };

    const dupe = await this.store.vaultAccounts.findOne({
      env: src.env,
      role: src.role,
      email: src.email,
      projectId: toProjectId,
    });
    if (dupe) return { ok: false, error: "conflict" };

    const { _id: _srcId, ...rest } = src;
    const now = new Date();
    const inserted = await this.store.vaultAccounts.insertOne({
      ...rest,
      projectId: toProjectId,
      updatedAt: now,
    });

    // Сессии — из ТОГО ЖЕ проекта, что и аккаунт-источник: легаси-аккаунт (без
    // projectId) ⇒ его сессии тоже легаси/дефолтного проекта (см. scope ниже).
    const scope = await resolveProjectScope(this.store);
    const sessionFilter: Record<string, unknown> = {
      env: src.env,
      role: src.role,
      email: src.email,
    };
    if (scope) {
      const srcProjectId = src.projectId ?? scope.defaultProjectId;
      Object.assign(
        sessionFilter,
        projectScopeFilter(srcProjectId, scope.defaultProjectId),
      );
    }
    const sessions = await this.store.vaultSessions
      .find(sessionFilter)
      .toArray();
    let copiedSessions = 0;
    for (const s of sessions) {
      const { _id: _sessionId, ...sessionRest } = s;
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.store.vaultSessions.insertOne({
          ...sessionRest,
          projectId: toProjectId,
        });
        copiedSessions++;
      } catch (err) {
        // Сессия с таким (env,role,email,name) уже есть в целевом проекте —
        // best-effort копирование, не бьёмся за перезапись существующей.
        // Реальные ошибки (НЕ duplicate key) не глотаем.
        if (!isDuplicateKeyError(err)) throw err;
      }
    }
    return {
      ok: true,
      accountId: String(inserted.insertedId),
      copiedSessions,
    };
  }

  /**
   * Сохраняет сессию (storageState Playwright), заменяя предыдущую для той же
   * тройки+имени, В СКОУПЕ активного проекта (тот же идиома, что и
   * upsertAccount): существующая сессия ищется в скоупе активного проекта
   * (легаси-доки без projectId — под ДЕФОЛТНЫМ), НОВАЯ штампуется активным
   * проектом ({@link activeProjectStamp}), только на вставке.
   *
   * @param storageStateJson JSON storageState (строка).
   * @returns Идентификатор сохранённой сессии.
   */
  async saveSession(
    env: string,
    role: VaultRole,
    email: string,
    storageStateJson: string,
    opts: {
      /** Имя сессии в рамках аккаунта; "" (дефолт) = основная (обратная совместимость). */
      name?: string;
      label?: string;
      authMethod?: VaultAuthMethod;
      service?: string;
      expiresAt?: Date;
      domains?: string[];
      /** Internal immutable owner for managed capture; never accepted from HTTP data. */
      projectId?: string;
    } = {},
  ): Promise<string> {
    const now = new Date();
    const name = opts.name ?? "";
    const set: Partial<VaultSessionDoc> = {
      storageStateEnc: this.seal(storageStateJson),
      lastOkAt: now,
      invalid: false,
      capturedAt: now,
    };
    if (opts.label !== undefined) set.label = opts.label;
    if (opts.authMethod !== undefined) set.authMethod = opts.authMethod;
    if (opts.service !== undefined) set.service = opts.service;
    if (opts.expiresAt !== undefined) set.expiresAt = opts.expiresAt;
    if (opts.domains !== undefined) set.domains = opts.domains;
    // Ключ уникальности — (env, role, email, name, projectId); name="" =
    // основная сессия. Требует миграции старых доков (name:"" проставляется в
    // mongo.connect()).
    let scopeFilter: Record<string, unknown>;
    let stampProjectId: string | undefined;
    if (opts.projectId !== undefined) {
      if (
        !ObjectId.isValid(opts.projectId) ||
        !(await this.store.projects.findOne({
          _id: new ObjectId(opts.projectId),
        }))
      ) {
        throw new Error("capture project is unavailable");
      }
      scopeFilter = { projectId: opts.projectId };
      stampProjectId = opts.projectId;
    } else {
      // Resolve once so an active-project change cannot split the lookup scope
      // from the owner stamped on insertion.
      const scope = await resolveProjectScope(this.store);
      scopeFilter = scope
        ? projectScopeFilter(scope.activeProjectId, scope.defaultProjectId)
        : {};
      stampProjectId = scope?.activeProjectId;
    }
    const res = await this.store.vaultSessions.findOneAndUpdate(
      { env, role, email, name, ...scopeFilter },
      {
        $set: set,
        $setOnInsert: {
          createdAt: now,
          ...(stampProjectId !== undefined
            ? { projectId: stampProjectId }
            : {}),
        },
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
   * `projectId` (задача #18, КРИТИЧНАЯ точка стыка с раннером — см.
   * runner/sessionMaterialize.ts) ОПЦИОНАЛЕН и, не будучи задан, НЕ добавляет
   * никакого скоупа по проекту (буквально прежнее поведение — как если бы
   * проектов не существовало вовсе). Задан — сужает поиск до сессий ИМЕННО
   * этого проекта (легаси-доки без `projectId` — под ДЕФОЛТНЫМ, см.
   * store/projects.ts): раннер передаёт СЮДА `RunDoc.projectId` прогона (а не
   * «текущий активный проект» панели — тот мог разойтись с ним к моменту
   * фактического исполнения прогона).
   *
   * @param env   Окружение сессии.
   * @param role  Роль аккаунта (user|admin).
   * @param email Email аккаунта (опционально); непустой сужает поиск до него.
   * @param projectId Id проекта прогона (опционально); не задан ⇒ без скоупа.
   * @returns JSON storageState или null, если валидной сессии нет.
   */
  async getSession(
    env: string,
    role: VaultRole,
    email?: string,
    name?: string,
    projectId?: string,
  ): Promise<string | null> {
    const filter: Record<string, unknown> = {
      env,
      role,
      invalid: { $ne: true },
    };
    if (email !== undefined && email !== "") filter.email = email;
    // name задан (в т.ч. "") — сужаем до конкретной именованной сессии; не задан
    // (undefined) — прежнее поведение: последняя валидная среди всех сессий.
    if (name !== undefined) filter.name = name;
    if (projectId !== undefined) {
      const scope = await resolveProjectScope(this.store);
      if (scope) {
        Object.assign(
          filter,
          projectScopeFilter(projectId, scope.defaultProjectId),
        );
      }
    }
    const doc = await this.store.vaultSessions
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(1)
      .next();
    if (!doc) return null;
    return this.open(doc.storageStateEnc);
  }

  /**
   * Метаданные всех сессий (без содержимого storageState), В СКОУПЕ активного
   * проекта (легаси-доки без projectId видны под ДЕФОЛТНЫМ, см.
   * store/projects.ts).
   *
   * @returns Список метаданных.
   */
  async listSessions(): Promise<SessionMeta[]> {
    const scopeFilter = await activeProjectListFilter(this.store);
    const docs = await this.store.vaultSessions
      .find(scopeFilter, { projection: { storageStateEnc: 0 } })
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
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.label !== undefined ? { label: d.label } : {}),
      ...(d.authMethod !== undefined ? { authMethod: d.authMethod } : {}),
      ...(d.service !== undefined ? { service: d.service } : {}),
      ...(d.capturedAt !== undefined ? { capturedAt: d.capturedAt } : {}),
      ...(d.expiresAt !== undefined ? { expiresAt: d.expiresAt } : {}),
      ...(d.domains !== undefined ? { domains: d.domains } : {}),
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
      { _id: new ObjectId(id), ...(await activeProjectListFilter(this.store)) },
      { $set: { invalid: true } },
    );
    return res.matchedCount > 0;
  }

  /**
   * Достаёт явно выбранную сессию по id: метаданные +
   * РАСШИФРОВАННЫЙ storageState для явно выбранной сессии.
   *
   * @param id Идентификатор сессии.
   * @returns Метаданные и storageState, либо null (не найдена/невалидный id).
   */
  async getSessionStorageById(id: string): Promise<{
    env: string;
    role: VaultRole;
    email: string;
    storageState: string;
  } | null> {
    if (!ObjectId.isValid(id)) return null;
    const doc = await this.store.vaultSessions.findOne({
      _id: new ObjectId(id),
      ...(await activeProjectListFilter(this.store)),
    });
    if (!doc) return null;
    return {
      env: doc.env,
      role: doc.role,
      email: doc.email,
      storageState: this.open(doc.storageStateEnc),
    };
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
      ...(await activeProjectListFilter(this.store)),
    });
    return res.deletedCount > 0;
  }
}

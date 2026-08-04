import {
  MongoClient,
  MongoServerError,
  type Collection,
  type Db,
  type Document,
  type IndexDescriptionInfo,
} from "mongodb";
import type {
  AccountGroupDoc,
  ActiveProjectSettingDoc,
  AiAgentEventDoc,
  AiAgentSessionDoc,
  AiDiagnosisDoc,
  BrowserProfileDoc,
  CatalogGroupDoc,
  CatalogOverrideDoc,
  CustomScenarioDoc,
  HitlPromptDoc,
  KnownIssueDoc,
  LlmConnectionDoc,
  LlmModelSnapshotDoc,
  LlmPolicyDoc,
  ProjectDoc,
  RunDoc,
  RunEventLogDoc,
  ScenarioGroupDoc,
  ScheduleDoc,
  SeqCounterDoc,
  TestAssetDoc,
  VaultAccountDoc,
  VaultSessionDoc,
  VisualBaselineDoc,
  WebhookDoc,
} from "./types.js";
import { log } from "../log.js";
import {
  dedupeDefaultProjects,
  migrateLegacyMaracuyaDefaultProject,
  migrateLegacyCatalogGroupsToDefaultProject,
} from "./projects.js";

/**
 * Обёртка над Mongo: ленивое подключение, типизированные коллекции, индексы.
 */
export class Store {
  private client: MongoClient;
  private db!: Db;

  constructor(
    private readonly uri: string,
    private readonly dbName: string,
  ) {
    this.client = new MongoClient(uri);
  }

  /** Подключается и создаёт индексы (идемпотентно). */
  async connect(): Promise<void> {
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    await this.runs.createIndex({ seq: -1 });
    await this.runs.createIndex({ status: 1, createdAt: 1 });
    const overrideIndexes = await this.indexesOrEmpty(this.overrides);
    if (overrideIndexes.some((idx) => idx.name === "scenarioId_1")) {
      await this.overrides.dropIndex("scenarioId_1");
    }
    await this.overrides.createIndex(
      { scenarioId: 1, projectId: 1 },
      { unique: true },
    );
    await this.hitlPrompts.createIndex({ status: 1, createdAt: 1 });
    // vault_accounts (задача #18, per-проектные аккаунты/сессии): раньше был
    // ГЛОБАЛЬНЫЙ уникальный индекс (env,role,email) — теперь compound
    // (env,role,email,projectId), тот же паттерн drop-old-then-create, что и у
    // scenario_groups (name_1 → name_1+projectId_1, см. код-ревью FIX4) выше:
    // СНАЧАЛА дропаем старый индекс, если он остался от БД, поднятой до этого
    // фикса — иначе он продолжил бы блокировать один и тот же env+role+email в
    // разных проектах ДАЖЕ после появления нового compound-индекса. Старые
    // доки без projectId (индексируются как null) УЖЕ уникальны между собой по
    // старому индексу — миграция не упадёт на E11000. Идемпотентно: на
    // повторных стартах `env_1_role_1_email_1` уже нет — drop пропускается.
    const vaultAccountIndexes = await this.indexesOrEmpty(this.vaultAccounts);
    if (vaultAccountIndexes.some((i) => i.name === "env_1_role_1_email_1")) {
      await this.vaultAccounts.dropIndex("env_1_role_1_email_1");
    }
    await this.vaultAccounts.createIndex(
      { env: 1, role: 1, email: 1, projectId: 1 },
      { unique: true },
    );
    await this.vaultSessions.createIndex({ env: 1, role: 1 });
    // Множественные именованные сессии на аккаунт: миграция старых доков без
    // поля name (проставляем name:"" = основная), затем уникальный индекс по
    // (env, role, email, name). Миграция ОБЯЗАТЕЛЬНА до индекса — иначе
    // отсутствующее name трактуется как null и уникальность конфликтует.
    await this.vaultSessions.updateMany(
      { name: { $exists: false } },
      { $set: { name: "" } },
    );
    // Тот же per-проектный переход, что и у vault_accounts выше: старый
    // глобальный (env,role,email,name) → compound (…,projectId).
    // Drop-old-then-create, идемпотентно (см. комментарий у vault_accounts).
    const vaultSessionIndexes = await this.indexesOrEmpty(this.vaultSessions);
    if (
      vaultSessionIndexes.some((i) => i.name === "env_1_role_1_email_1_name_1")
    ) {
      await this.vaultSessions.dropIndex("env_1_role_1_email_1_name_1");
    }
    await this.vaultSessions.createIndex(
      { env: 1, role: 1, email: 1, name: 1, projectId: 1 },
      { unique: true },
    );
    // Не более одного golden=true на suite+env (частичный уникальный индекс —
    // единственность гарантирована и на уровне Mongo, не только в коде POST /golden).
    const runIndexes = await this.indexesOrEmpty(this.runs);
    if (runIndexes.some((idx) => idx.name === "suite_1_env_1")) {
      await this.runs.dropIndex("suite_1_env_1");
    }
    await this.runs.createIndex(
      { suite: 1, env: 1, projectId: 1 },
      { unique: true, partialFilterExpression: { golden: true } },
    );
    await this.knownIssues.createIndex({ testId: 1, projectId: 1 });
    await this.knownIssues.createIndex({ active: 1, projectId: 1 });
    await this.customScenarios.createIndex({ id: 1 }, { unique: true });
    await this.customScenarios.createIndex({ archived: 1 });
    await this.testAssets.createIndex({ id: 1 }, { unique: true });
    await this.testAssets.createIndex({
      projectId: 1,
      archived: 1,
      createdAt: -1,
    });
    await this.testAssets.createIndex({ expiresAt: 1 }, { sparse: true });
    await this.aiDiagnoses.createIndex(
      { runSeq: 1, testId: 1 },
      { unique: true },
    );
    await this.llmConnections.createIndex(
      { scope: 1, projectId: 1, name: 1 },
      { unique: true },
    );
    await this.llmModels.createIndex(
      { connectionId: 1, modelId: 1 },
      { unique: true },
    );
    await this.llmPolicies.createIndex(
      { scope: 1, projectId: 1, feature: 1, tier: 1 },
      { unique: true },
    );
    await this.schedules.createIndex({ enabled: 1, projectId: 1 });
    await this.webhooks.createIndex({ enabled: 1 });
    const visualBaselineIndexes = await this.indexesOrEmpty(
      this.visualBaselines,
    );
    if (visualBaselineIndexes.some((idx) => idx.name === "name_1_env_1")) {
      await this.visualBaselines.dropIndex("name_1_env_1");
    }
    await this.visualBaselines.createIndex(
      { name: 1, env: 1, projectId: 1 },
      { unique: true },
    );
    // scenario_groups («Мои наборы», см. код-ревью FIX4): раньше был ГЛОБАЛЬНЫЙ
    // уникальный индекс {name:1} — а PUT/DELETE/overrides/run искали набор по
    // name БЕЗ скоупа проекта (см. http/routes/scenarioGroups.ts). Итог: два
    // РАЗНЫХ проекта не могли завести набор с одинаковым слагом (ложный 409),
    // хотя по факту это разные наборы. Меняем уникальность на compound
    // (name, projectId) — тот же паттерн drop-old-then-create, что и у
    // isDefault_1 выше (см. FIX1): СНАЧАЛА дропаем старый индекс `name_1`,
    // если он остался от БД, поднятой до этого фикса — иначе он продолжил бы
    // блокировать одинаковые имена в разных проектах ДАЖЕ после появления
    // нового compound-индекса (Mongo допускает оба индекса одновременно, у
    // них разные ключи → разные автоимена, конфликта имён индексов нет, но
    // старая уникальность осталась бы в силе). Старые доки без projectId
    // (индексируются как null) УЖЕ уникальны по name между собой — это
    // гарантировал старый индекс, так что миграция не упадёт на E11000.
    // Идемпотентно: на повторных стартах `name_1` уже нет (задропан прошлым
    // стартом) — проверка просто пропускает drop, createIndex — no-op.
    const scenarioGroupIndexes = await this.indexesOrEmpty(this.scenarioGroups);
    if (scenarioGroupIndexes.some((i) => i.name === "name_1")) {
      await this.scenarioGroups.dropIndex("name_1");
    }
    await this.scenarioGroups.createIndex(
      { name: 1, projectId: 1 },
      { unique: true },
    );
    await this.accountGroups.createIndex({ name: 1 }, { unique: true });
    // Именованные профили браузера (задача #31): compound-уникальность
    // (name, projectId) СРАЗУ (та же модель, что у scenario_groups после
    // FIX4) — коллекция новая, старого глобально-уникального индекса нет,
    // поэтому drop-old-then-create не нужен, просто createIndex.
    await this.browserProfiles.createIndex(
      { name: 1, projectId: 1 },
      { unique: true },
    );
    // Полный журнал шагов прогона: постраничная выборка по (seq, _id) —
    // «после этого id» плюс отбор по конкретному прогону.
    await this.runEvents.createIndex({ seq: 1, _id: 1 });
    // ИИ-агент сборки сценариев: одна сессия — один документ (уникальный
    // sessionId), события сессии — постраничная выборка по (sessionId, seq).
    await this.aiAgentSessions.createIndex({ sessionId: 1 }, { unique: true });
    await this.aiAgentEvents.createIndex({ sessionId: 1, seq: 1 });
    // Сначала переносим прежний дефолт Maracuya в обычный проект. Внутри
    // миграции legacy-документы получают его projectId ДО появления нового
    // нейтрального default, поэтому они не оказываются в пустом проекте.
    const migratedLegacyMaracuya =
      await migrateLegacyMaracuyaDefaultProject(this);
    if (migratedLegacyMaracuya > 0) {
      log.info("projects: legacy Maracuya data assigned to project", {
        migrated: migratedLegacyMaracuya,
      });
    }
    // Проекты (см. код-ревью FIX1, HIGH): ДЕДУП дублей isDefault:true —
    // СНАЧАЛА, до создания уникального индекса (иначе создание индекса на
    // уже дублирующихся данных упадёт с E11000). Дедуп схлопывает старые
    // артефакты гонки (лениво сеянный дефолт до этого фикса) к ОДНОМУ
    // дефолтному проекту — см. store/projects.ts dedupeDefaultProjects.
    const dedupedDefaults = await dedupeDefaultProjects(this);
    if (dedupedDefaults > 0) {
      log.warn("projects: дедуп дублей isDefault", {
        deduped: dedupedDefaults,
      });
    }
    // Partial-unique индекс: гарантирует РОВНО ОДИН isDefault:true на уровне
    // самой БД (не только check-then-act в коде, см. ensureDefaultProject) —
    // закрывает окно гонки параллельных первых запросов к сиду.
    // ВАЖНО: на БД, поднятой ДО этого фикса, уже есть СТАРЫЙ не-unique индекс
    // `isDefault_1` (из прежнего createIndex). Mongo не даёт создать индекс с
    // тем же именем, но другими опциями (unique/partial) → сначала дропаем
    // старый, если он есть и не partial-unique. Идемпотентно: на последующих
    // стартах индекс уже правильный → drop пропускается, createIndex — no-op.
    const projIndexes = await this.indexesOrEmpty(this.projects);
    const existingDefaultIdx = projIndexes.find(
      (i) => i.name === "isDefault_1",
    );
    if (existingDefaultIdx && existingDefaultIdx.unique !== true) {
      await this.projects.dropIndex("isDefault_1");
    }
    await this.projects.createIndex(
      { isDefault: 1 },
      { unique: true, partialFilterExpression: { isDefault: true } },
    );
    // catalog_groups: legacy-папки до этого релиза не имели projectId и были
    // защищены глобальным unique {name:1}. СНАЧАЛА гарантируем дефолтный
    // проект и проставляем его id во все legacy-доки, затем заменяем индекс на
    // per-project. Этот порядок сохраняет все папки и не допускает временной
    // коллизии имён внутри дефолтного проекта.
    const migratedCatalogGroups =
      await migrateLegacyCatalogGroupsToDefaultProject(this);
    if (migratedCatalogGroups > 0) {
      log.info("catalog_groups: legacy folders assigned to default project", {
        migrated: migratedCatalogGroups,
      });
    }
    const catalogGroupIndexes = await this.indexesOrEmpty(this.catalogGroups);
    if (catalogGroupIndexes.some((i) => i.name === "name_1")) {
      await this.catalogGroups.dropIndex("name_1");
    }
    await this.catalogGroups.createIndex(
      { projectId: 1, name: 1 },
      { unique: true },
    );
    log.info("mongo connected", { db: this.dbName });
  }

  /**
   * `listIndexes` на ещё не созданной коллекции отвечает NamespaceNotFound.
   * Для fresh DB это нормальное состояние: последующий createIndex создаст
   * коллекцию. Другие ошибки не скрываем.
   */
  private async indexesOrEmpty<T extends Document>(
    collection: Collection<T>,
  ): Promise<IndexDescriptionInfo[]> {
    try {
      return await collection.listIndexes().toArray();
    } catch (error) {
      if (
        error instanceof MongoServerError &&
        (error.code === 26 || error.codeName === "NamespaceNotFound")
      ) {
        return [];
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  get runs(): Collection<RunDoc> {
    return this.db.collection<RunDoc>("runs");
  }

  get overrides(): Collection<CatalogOverrideDoc> {
    return this.db.collection<CatalogOverrideDoc>("catalog_overrides");
  }

  get hitlPrompts(): Collection<HitlPromptDoc> {
    return this.db.collection<HitlPromptDoc>("hitl_prompts");
  }

  get vaultAccounts(): Collection<VaultAccountDoc> {
    return this.db.collection<VaultAccountDoc>("vault_accounts");
  }

  get vaultSessions(): Collection<VaultSessionDoc> {
    return this.db.collection<VaultSessionDoc>("vault_sessions");
  }

  get knownIssues(): Collection<KnownIssueDoc> {
    return this.db.collection<KnownIssueDoc>("known_issues");
  }

  get customScenarios(): Collection<CustomScenarioDoc> {
    return this.db.collection<CustomScenarioDoc>("custom_scenarios");
  }

  /** Project-scoped binary fixture metadata. Bytes live outside Mongo. */
  get testAssets(): Collection<TestAssetDoc> {
    return this.db.collection<TestAssetDoc>("test_assets");
  }

  get aiDiagnoses(): Collection<AiDiagnosisDoc> {
    return this.db.collection<AiDiagnosisDoc>("ai_diagnoses");
  }

  /** Зашифрованные LLM-подключения (qa_db.llm_connections). */
  get llmConnections(): Collection<LlmConnectionDoc> {
    return this.db.collection<LlmConnectionDoc>("llm_connections");
  }

  /** Кэш динамически полученных моделей (qa_db.llm_models). */
  get llmModels(): Collection<LlmModelSnapshotDoc> {
    return this.db.collection<LlmModelSnapshotDoc>("llm_models");
  }

  /** Маршруты LLM-функций (qa_db.llm_policies). */
  get llmPolicies(): Collection<LlmPolicyDoc> {
    return this.db.collection<LlmPolicyDoc>("llm_policies");
  }

  get schedules(): Collection<ScheduleDoc> {
    return this.db.collection<ScheduleDoc>("schedules");
  }

  get webhooks(): Collection<WebhookDoc> {
    return this.db.collection<WebhookDoc>("webhooks");
  }

  get visualBaselines(): Collection<VisualBaselineDoc> {
    return this.db.collection<VisualBaselineDoc>("visual_baselines");
  }

  get catalogGroups(): Collection<CatalogGroupDoc> {
    return this.db.collection<CatalogGroupDoc>("catalog_groups");
  }

  get accountGroups(): Collection<AccountGroupDoc> {
    return this.db.collection<AccountGroupDoc>("account_groups");
  }

  /** Именованные запускаемые наборы сценариев («Мои наборы», qa_db.scenario_groups). */
  get scenarioGroups(): Collection<ScenarioGroupDoc> {
    return this.db.collection<ScenarioGroupDoc>("scenario_groups");
  }

  /** Именованные профили браузера (задача #31, qa_db.browser_profiles). */
  get browserProfiles(): Collection<BrowserProfileDoc> {
    return this.db.collection<BrowserProfileDoc>("browser_profiles");
  }

  get counters(): Collection<SeqCounterDoc> {
    return this.db.collection<SeqCounterDoc>("counters");
  }

  /** Проекты (qa_db.projects) — фундамент мульти-проектности, см. store/projects.ts. */
  get projects(): Collection<ProjectDoc> {
    return this.db.collection<ProjectDoc>("projects");
  }

  /** Синглтон-настройки (qa_db.settings), сейчас — только активный проект. */
  get settings(): Collection<ActiveProjectSettingDoc> {
    return this.db.collection<ActiveProjectSettingDoc>("settings");
  }

  /** Полный журнал шагов прогонов (qa_db.run_events). */
  get runEvents(): Collection<RunEventLogDoc> {
    return this.db.collection<RunEventLogDoc>("run_events");
  }

  /** Сессии ИИ-агента сборки сценариев (qa_db.ai_agent_sessions). */
  get aiAgentSessions(): Collection<AiAgentSessionDoc> {
    return this.db.collection<AiAgentSessionDoc>("ai_agent_sessions");
  }

  /** Живой лог событий сессий ИИ-агента (qa_db.ai_agent_events). */
  get aiAgentEvents(): Collection<AiAgentEventDoc> {
    return this.db.collection<AiAgentEventDoc>("ai_agent_events");
  }

  /**
   * Следующий человекочитаемый номер прогона — атомарным счётчиком (без гонок
   * при параллельной постановке в очередь).
   *
   * Счётчик живёт в коллекции `counters` (`_id:"runSeq"`) и инкрементируется
   * через findOneAndUpdate+$inc. При ПЕРВОЙ инициализации стартует не с 1, а с
   * max(seq) существующих прогонов: иначе номера новых прогонов столкнулись бы
   * со старыми записями в `runs` (счётчик добавлен позже самих прогонов).
   *
   * @returns Следующий номер прогона (>= 1).
   */
  async nextRunSeq(): Promise<number> {
    // Ленивая инициализация: если счётчика ещё нет — заводим его на max(seq)
    // существующих прогонов ($setOnInsert идемпотентен при гонке двух init).
    const existing = await this.counters.findOne({ _id: "runSeq" });
    if (!existing) {
      const last = await this.runs.find().sort({ seq: -1 }).limit(1).next();
      const base = last?.seq ?? 0;
      await this.counters.updateOne(
        { _id: "runSeq" },
        { $setOnInsert: { value: base } },
        { upsert: true },
      );
    }
    const res = await this.counters.findOneAndUpdate(
      { _id: "runSeq" },
      { $inc: { value: 1 } },
      { upsert: true, returnDocument: "after" },
    );
    return res?.value ?? 1;
  }
}

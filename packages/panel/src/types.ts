/**
 * Типы REST-контракта control-plane (`packages/control/src/store/types.ts`,
 * `packages/control/src/http/api.ts`) и каталога сценариев
 * (`packages/catalog/src/schema.ts`), продублированные для панели.
 *
 * ВАЖНО: реальные данные раннера иногда несут значения статуса теста вне
 * заявленного enum (`RunTestResult.status`) — например Playwright-репортер
 * отдаёт "expected"/"unexpected" вместо "passed"/"failed". Панель не должна
 * падать на таких значениях, поэтому UI-слой (StatusBadge) трактует любой
 * незнакомый статус как есть, не бросая исключений.
 */

/** Статус прогона. */
export type RunStatus =
  "queued" | "running" | "passed" | "failed" | "stopped" | "error";

/** Кто/что инициировал прогон. */
export interface RunTrigger {
  type: "panel" | "bot" | "cron" | "api";
  actor?: string;
}

/** Вид приложенного к тесту артефакта (медиа/трейс из репортера Playwright). */
export type AttachmentKind = "video" | "screenshot" | "trace";

/**
 * Артефакт теста: видео прогона, скриншот падения или Playwright-трейс.
 * `path` релятивен к корню артефактов (см. artifactUrl в api.ts) —
 * файл раздаётся статикой control-plane по `/artifacts/<path>?token=`.
 */
export interface RunTestAttachment {
  kind: AttachmentKind;
  path: string;
}

/**
 * Результат одного теста внутри прогона (из JSON-репортера Playwright).
 * Тип статуса расширен строкой — см. предупреждение выше о расхождении
 * контракта и реальных данных.
 */
export interface RunTestResult {
  scenarioId?: string | null;
  title: string;
  project: string;
  status:
    | "passed"
    | "failed"
    | "skipped"
    | "flaky"
    | "timedOut"
    | "interrupted"
    | (string & {});
  durationMs: number;
  error?: string | null;
  /** Медиа/трейс теста (video/screenshot/trace) — появляются при провале. */
  attachments?: RunTestAttachment[];
}

/**
 * Текущий выполняемый тест внутри живого прогресса прогона.
 * Поле новое (см. предупреждение в шапке файла про контракт бэка) —
 * приходит только пока прогон реально выполняется.
 */
export interface RunProgressCurrent {
  title: string;
  project: string;
  scenarioId?: string | null;
}

/**
 * Живой прогресс прогона (`Run.progress`), заполняется бэком по ходу
 * выполнения тестов. Отсутствует у старых прогонов (до появления контракта)
 * и у прогонов без live-репортинга — UI обязан деградировать в обычный вид.
 */
export interface RunProgress {
  current: RunProgressCurrent | null;
  done: number;
  total: number;
  /** Текущий шаг активного теста (действие playwright/именованный test.step) —
   *  живой лог «куда кликает». Может отсутствовать (старые прогоны/без репортинга). */
  currentStep?: string | null;
}

/**
 * Документ прогона в qa_db.runs.
 *
 * ВАЖНО: `suite` теперь опционален — прогон может быть запущен НАБОРОМ
 * СЦЕНАРИЕВ (`scenarios`) без suite вовсе. Панель обязана обрабатывать оба
 * варианта (см. `describeRunWhat` в format.ts).
 */
export interface RunDoc {
  _id?: string;
  seq: number;
  suite?: string;
  env: string;
  platforms: string;
  /** Id сценариев каталога, если прогон запущен набором сценариев (а не suite). */
  scenarios?: string[];
  /**
   * Прогон запущен в режиме наблюдения («живой экран браузера») — панель
   * подключается к `GET /runs/:seq/live` (SSE-поток JPEG-кадров) и показывает
   * их в реальном времени, пока прогон выполняется (см. RunDetailSection).
   */
  live?: boolean;
  trigger: RunTrigger;
  status: RunStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  stats?: { passed: number; failed: number; skipped: number; flaky: number };
  /** Наполняется по ходу выполнения (не только в конце) — см. RunProgress. */
  perTest?: RunTestResult[];
  /** Живой прогресс выполнения — только пока status=running (см. предупреждение выше). */
  progress?: RunProgress | null;
  /** Аккаунт vault, использованный прогоном (email/id в контракте runner). */
  accountId?: string;
  /** Роль выбранного аккаунта. */
  accountRole?: "user" | "admin";
  /** Точное имя именованной сессии; отсутствие означает серверный автовыбор. */
  sessionName?: string;
  /** Immutable project/target/account context captured by the server. */
  executionContext?: {
    projectId: string;
    targetId: string;
    target: {
      id: string;
      name: string;
      env: string;
      webUrl: string;
      riskClass?: "safe" | "live";
    };
    /** Версии pack зафиксированы при старте, поэтому деталка не зависит от текущего проекта. */
    packRefs: Array<{ id: string; version: string }>;
    safetyMode: "safe" | "confirmed";
  };
  /**
   * Точный источник импортированного теста, выбранный при постановке прогона.
   * Отсутствует у пользовательских сценариев и исторических прогонов до
   * появления выбора test pack.
   */
  packSelection?: {
    packId: string;
    packVersion: string;
    selection:
      | { kind: "recommended" }
      | { kind: "all" }
      | { kind: "project"; project: string }
      | { kind: "file"; file: string; project?: string }
      | { kind: "test"; testId: string };
  } | null;
  /** Immutable scenario heads used by run details after catalog changes. */
  snapshot?: {
    capturedAt: string;
    suite?: string;
    scenarios: Array<{
      id: string;
      title: string;
      description?: string;
      kind?: string;
      checks?: Array<{ text: string }>;
      steps?: DraftStep[];
      sourceFile?: string;
      packId?: string;
      packVersion?: string;
      project?: string;
      line?: number;
    }>;
  };
  /** Снимок применённых настроек браузера — нужен в том числе для точного repeat. */
  browserState?: {
    clearCookies?: boolean;
    clearCache?: boolean;
    userAgent?: string;
    locale?: string;
    timezone?: string;
    viewport?: string;
    network?:
      | "offline"
      | "slow-3g"
      | "fast-3g"
      | { downloadKbps: number; uploadKbps: number; latencyMs: number };
    engine?: "chromium" | "firefox" | "webkit";
    channel?: string;
    device?: string;
  };
  /** Имя профиля браузера, выбранного при создании прогона. */
  browserProfile?: string;
  artifactsPath?: string;
  errorMessage?: string;
}

/** Ответ GET /runs. */
export interface RunsListResponse {
  runs: RunDoc[];
}

/** Ответ GET /runs/:seq. */
export interface RunDetailResponse {
  run: RunDoc;
}

/** Ответ POST /runs. */
export interface CreateRunResponse {
  seq: number;
  status: RunStatus;
}

/** Ответ POST /runs/:seq/stop. */
export interface StopRunResponse {
  stopped: boolean;
}

// ── Каталог ──────────────────────────────────────────────────────────────────

/** Известное имя окружения. */
export type EnvName = "local" | "dev" | "prod";

/** Политика прогона в окружении. */
export type EnvAction = "full" | "safe" | "skip";

/** Текстовая проверка сценария. */
export interface Check {
  id?: string;
  text: string;
  template?: { name: string; params: Record<string, unknown> };
}

/** HITL-спецификация сценария (полуавтоматический шаг). */
export interface HitlSpec {
  kind: "otp-email" | "otp-sms" | "confirm" | "credential";
  prompt: string;
  timeoutMs?: number;
}

/** LLM-проверка сценария. */
export interface LlmCheck {
  rubric: string;
  model?: string;
  strict: boolean;
}

/** Правка каталога поверх кода (из Mongo), приложенная API к сценарию. */
export interface CatalogOverride {
  enabled?: boolean;
  quarantined?: boolean;
  note?: string;
}

/**
 * Мета одного сценария каталога (catalog.json + override из Mongo).
 *
 * ВАЖНО: у кастомных сценариев (`kind:"custom"`, подмешаны из Mongo) часть полей
 * отсутствует (envPolicy/destructive/relatedServices/sourceFile), поэтому они
 * опциональны — UI обязан деградировать (см. `?? []` в местах чтения).
 */
export interface ScenarioMeta {
  id: string;
  title: string;
  description?: string;
  kind: "auto" | "semi" | "manual" | "custom";
  suites: string[];
  platforms: string[];
  requires: string[];
  envPolicy?: Partial<Record<EnvName, EnvAction>>;
  destructive?: boolean;
  relatedServices?: string[];
  checks: Check[];
  hitl?: HitlSpec | null;
  llmChecks?: LlmCheck[];
  tags?: string[];
  /** Pack, который поставил встроенный сценарий; у своих тестов отсутствует. */
  packId?: string;
  sourceFile?: string;
  /** Шаги кастомного сценария (только для kind:"custom") — для предзаполнения редактора. */
  steps?: DraftStep[];
  /** Версия кастомного сценария (растёт при каждом PUT). */
  version?: number;
  override: CatalogOverride | null;
}

// ── Кастомные сценарии и LLM-ассистент (Фаза 5) ──────────────────────────────
//
// Контракт: см. docs/ARCHITECTURE.md → «Кастомные сценарии и LLM (Фаза 5)» и
// packages/catalog/src/{steps,customScenario}.ts (единый источник схемы шагов).

/**
 * Один шаг кастомного сценария в «сыром» виде `{ type, ...params }`.
 *
 * Панель НЕ дублирует zod-union из `@qa/catalog` (он разъедется) — форму шага
 * знает конструктор через шаблоны `GET /ai/step-templates`, а авторитетную
 * валидацию делает control-plane при сохранении. Здесь — гибкий словарь полей.
 */
export interface DraftStep {
  type: string;
  [param: string]: unknown;
}

/** Описание одного параметра шаблона шага (тип/обязательность/подсказка). */
export interface StepParamDoc {
  name: string;
  /** Человекочитаемый тип: "string" | "number" | "string[]". */
  type: string;
  required: boolean;
  description: string;
}

/** Метаданные шаблона шага из белого списка (GET /ai/step-templates). */
export interface StepTemplateDoc {
  type: string;
  description: string;
  params: StepParamDoc[];
}

/** Ответ GET /ai/step-templates. */
export interface StepTemplatesResponse {
  templates: StepTemplateDoc[];
}

/** Ответ POST /ai/draft — черновик шагов по русскому описанию. */
export interface AiDraftResponse {
  steps: DraftStep[];
  warnings: string[];
}

/** Документ кастомного сценария (custom_scenarios). */
export interface CustomScenarioDoc {
  id: string;
  title: string;
  description?: string;
  steps: DraftStep[];
  suites: string[];
  envPolicy?: Partial<Record<EnvName, EnvAction>>;
  archived: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Ответ POST/PUT /custom-scenarios — созданный/обновлённый документ. */
export interface CustomScenarioResponse {
  scenario: CustomScenarioDoc;
}

/**
 * Готовая тест-заготовка из галереи (`GET /scenario-templates`).
 * «Взять как свой» (`POST /scenario-templates/take`) создаёт из неё
 * редактируемую custom-копию.
 */
export interface ScenarioTemplate {
  /** Capability pack: generic-web works as a starting point for any project. */
  packId: string;
  id: string;
  title: string;
  description: string;
  /** Категория для группировки в галерее (русская строка). */
  category: string;
  /** Требует ли логина (шаги auth-домена). */
  requiresAuth?: boolean;
  /** Example selectors/paths require an explicit product-specific edit first. */
  needsCustomization?: boolean;
  steps: DraftStep[];
}

/** Ответ GET /scenario-templates. */
export interface ScenarioTemplatesResponse {
  templates: ScenarioTemplate[];
}

/**
 * Ответ POST /ai/diagnose — LLM-диагноз падения теста.
 *
 * `diagnosis` — текст-резюме (для v1-фолбэка это единственное содержательное
 * поле). Остальные поля — «ИИ-диагноз v2» (см. control/src/store/types.ts,
 * AiDiagnosisDoc): опциональны, старые кэшированные записи их не несут —
 * UI обязан деградировать к `diagnosis` как есть (см. AiDiagnosisCard).
 */
export interface AiDiagnoseResponse {
  diagnosis: string;
  cached?: boolean;
  /** Вероятная причина падения (v2). */
  cause?: string;
  /** Какой именно шаг/действие упало (v2). */
  failedStep?: string;
  /** Что проверить в первую очередь (v2). */
  suggestion?: string;
  /** Уверенность модели в диагнозе (v2). */
  confidence?: "low" | "medium" | "high";
  /** Похоже ли на уже известную проблему (v2). */
  likelyKnownIssue?: boolean;
}

/**
 * Один закэшированный диагноз падения из bulk-ответа `GET /runs/:seq/diagnoses`
 * (qa_db.ai_diagnoses, см. control/src/store/types.ts → AiDiagnosisDoc).
 * Наполняется и авто-триггером control-plane на упавших прогонах, и ручным
 * `POST /ai/diagnose`. Ключ для поиска диагноза конкретного теста — `testId`
 * (см. testKey в format.ts).
 */
export interface AiDiagnosisEntry {
  runSeq: number;
  testId: string;
  diagnosis: string;
  model: string;
  createdAt: string;
  cause?: string;
  failedStep?: string;
  suggestion?: string;
  confidence?: "low" | "medium" | "high";
  likelyKnownIssue?: boolean;
}

/** Ответ GET /runs/:seq/diagnoses — bulk уже посчитанных диагнозов прогона. */
export interface RunDiagnosesResponse {
  seq: number;
  diagnoses: AiDiagnosisEntry[];
}

/** Ответ GET /catalog. */
export interface CatalogResponse {
  generatedAt?: string;
  scenarios: ScenarioMeta[];
}

/** Тело PUT /catalog/:scenarioId/override. */
export interface CatalogOverrideRequest {
  enabled?: boolean;
  quarantined?: boolean;
  note?: string;
  updatedBy?: string;
}

// ── Тренды ───────────────────────────────────────────────────────────────────

/** Одна строка агрегата GET /trends. */
export interface TrendRow {
  _id: { scenario: string | null; title: string };
  total: number;
  passed: number;
  avgMs: number;
}

/** Ответ GET /trends. */
export interface TrendsResponse {
  trends: TrendRow[];
}

// ── Живой лог шагов прогона (GET /runs/:seq/log) ────────────────────────────

/** Тип записи полного журнала шагов прогона (qa_db.run_events). */
export type RunLogEventType = "test-begin" | "test-end" | "step-end";

/** Полезная нагрузка события `test-begin` (см. control/src/store/types.ts, RunEvent). */
export interface RunLogTestBeginPayload {
  title: string;
  project: string;
  scenarioId?: string;
}

/** Полезная нагрузка события `test-end`. */
export interface RunLogTestEndPayload {
  title: string;
  project: string;
  status: string;
  durationMs: number;
  scenarioId?: string;
  error?: string;
}

/** Полезная нагрузка события `step-end` (шаг test.step / действие pw:api). */
export interface RunLogStepEndPayload {
  testTitle: string;
  project: string;
  title: string;
  category: string;
  durationMs: number;
  /** Вложенность (0 — верхний уровень); бэк хранит только depth ≤ 2. */
  depth: number;
  error?: string;
}

/** Одна запись живого лога (см. GET /runs/:seq/log). */
export interface RunLogEvent {
  /** ObjectId записи (строкой) — используется как курсор пагинации `after`. */
  id: string;
  ts: string;
  type: RunLogEventType;
  payload:
    | RunLogTestBeginPayload
    | RunLogTestEndPayload
    | RunLogStepEndPayload
    | Record<string, unknown>;
}

/** Ответ GET /runs/:seq/log. */
export interface RunLogResponse {
  events: RunLogEvent[];
  /** Курсор для следующего запроса (`?after=`) — id последнего отданного события. */
  nextAfter: string | null;
  /** true — есть ещё события за пределами `limit` (нужна ещё одна страница). */
  hasMore: boolean;
}

// ── Наблюдаемость браузера прогона: консоль/сеть/SSE (GET /runs/:seq/events, задача #19) ──

/** Уровень консольного сообщения браузера. */
export type BrowserConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

/** Полезная нагрузка события консоли браузера (`channel=console`). */
export interface BrowserConsolePayload {
  level: BrowserConsoleLevel;
  text: string;
  location?: string;
  scenarioId?: string;
}

/**
 * Полезная нагрузка сетевого события браузера (`channel=network`).
 *
 * Заголовки/тело (задача #41) приходят уже МАСКИРОВАННЫМИ из e2e — секретные
 * значения показываются строкой «masked», панель их просто отображает как
 * есть. Поля опциональны: старые прогоны и запросы без захвата детали их не
 * несут — UI обязан деградировать (см. NetworkDetail в BrowserEventsTab).
 */
export interface BrowserNetworkPayload {
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
  durationMs?: number;
  failed?: boolean;
  errorText?: string;
  scenarioId?: string;
  /** Заголовки запроса. */
  reqHeaders?: Record<string, string>;
  /** Заголовки ответа. */
  respHeaders?: Record<string, string>;
  /** Превью тела запроса (усечено). */
  reqBodyPreview?: string;
  /** Превью тела ответа (усечено). */
  respBodyPreview?: string;
}

/** Фаза SSE-потока браузера. */
export type BrowserSsePhase = "open" | "message" | "error" | "close";

/** Полезная нагрузка события SSE-потока браузера (`channel=sse`). */
export interface BrowserSsePayload {
  url: string;
  phase: BrowserSsePhase;
  eventName?: string;
  dataPreview?: string;
  bytes?: number;
  scenarioId?: string;
}

/** Канал журнала `GET /runs/:seq/events`: `step` объединяет test-begin/test-end/step-end
 *  (тот же журнал, что и GET /runs/:seq/log), остальные — браузерная наблюдаемость. */
export type RunEventChannel = "console" | "network" | "sse" | "step";

/** Тип записи в ответе `GET /runs/:seq/events` (журнал шагов + браузерные каналы). */
export type RunEventEntryType = RunLogEventType | "console" | "network" | "sse";

/** Одна запись журнала наблюдаемости прогона (см. GET /runs/:seq/events). */
export interface RunEventEntry {
  /** ObjectId записи (строкой) — курсор пагинации `after`, как в RunLogEvent. */
  id: string;
  ts: string;
  type: RunEventEntryType;
  payload:
    | RunLogTestBeginPayload
    | RunLogTestEndPayload
    | RunLogStepEndPayload
    | BrowserConsolePayload
    | BrowserNetworkPayload
    | BrowserSsePayload
    | Record<string, unknown>;
}

/** Ответ GET /runs/:seq/events. */
export interface RunEventsResponse {
  events: RunEventEntry[];
  nextAfter: string | null;
  hasMore: boolean;
}

// ── Логи сервера (Grafana/Loki, GET /logs, задача #19) ──────────────────────

/** Одна строка серверного лога (см. control/src/observability/loki.ts, LokiLine). */
export interface ServerLogLine {
  ts: string;
  line: string;
  service: string;
}

/** Ответ GET /logs. */
export interface ServerLogsResponse {
  lines: ServerLogLine[];
}

// ── HITL ─────────────────────────────────────────────────────────────────────
//
// Контракт добавлялся параллельным агентом во время работы над панелью —
// см. packages/control/src/http/api.ts и store/types.ts (HitlPromptDoc).
// Панель обращается к нему как к обычному разделу, но HitlPage.tsx всё равно
// трактует 404 как «модуль ещё не подключён» (защита от рассинхрона версий
// control-plane, если панель задеплоят раньше HITL-роутов).

/** Разновидность HITL-запроса. */
export type HitlKind =
  "otp-email" | "otp-sms" | "confirm" | "credential" | "manual-check";

/** Статус HITL-запроса. */
export type HitlStatus = "pending" | "answered" | "expired" | "cancelled";

/** Запрос ввода человека (qa_db.hitl_prompts). */
export interface HitlPrompt {
  _id: string;
  runSeq?: number;
  kind: HitlKind;
  prompt: string;
  status: HitlStatus;
  answer?: string;
  createdAt: string;
  answeredAt?: string;
  expiresAt: string;
  answeredBy?: string;
}

/** Ответ GET /hitl/pending. */
export interface HitlPendingResponse {
  prompts: HitlPrompt[];
}

/** Тело POST /hitl/:id/answer. */
export interface HitlAnswerRequest {
  answer: string;
  answeredBy?: string;
}

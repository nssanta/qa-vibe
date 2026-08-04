import type { ObjectId } from "mongodb";
import type { Step } from "@qa/catalog";

/** Медиа-артефакт теста (видео/скриншот/trace). Путь — относительно artifactsDir. */
export interface RunTestAttachment {
  kind: "video" | "screenshot" | "trace";
  /** Путь относительно artifactsDir (раздаётся статикой /artifacts?token=…). */
  path: string;
}

/** Статус прогона. */
export type RunStatus =
  "queued" | "running" | "passed" | "failed" | "stopped" | "error";

/** Кто/что инициировал прогон. */
export interface RunTrigger {
  type: "panel" | "bot" | "cron" | "api" | "schedule" | "webhook";
  /** Идентификатор инициатора (tg user id, имя пользователя панели и т.п.). */
  actor?: string;
}

/** Результат одного теста внутри прогона (из JSON-репортера Playwright). */
export interface RunTestResult {
  scenarioId?: string;
  title: string;
  project: string;
  status:
    "passed" | "failed" | "skipped" | "flaky" | "timedOut" | "interrupted";
  durationMs: number;
  error?: string;
  /** Медиа-артефакты теста (видео/скриншот/trace) с путями относительно artifactsDir. */
  attachments?: RunTestAttachment[];
  /**
   * Аннотация известной проблемы (не хранится в Mongo — проставляется на
   * лету в GET /runs/:seq по активным known_issues, см. src/http/api.ts).
   */
  knownIssue?: { reason: string; link?: string };
}

/** Указатель на текущий исполняемый тест (для live-прогресса). */
export interface RunProgressCurrent {
  title: string;
  project: string;
  scenarioId?: string;
}

/**
 * Живой прогресс прогона: текущий тест + счётчики done/total.
 *
 * `total` наращивается событиями `run-begin` каждой стадии (складывается),
 * `done` инкрементируется на каждый `test-end`. Источник истины по итогам —
 * финальный парс JSON-репорта (он заменяет perTest целиком).
 */
export interface RunProgress {
  current: RunProgressCurrent | null;
  done: number;
  total: number;
  /** Текущий шаг активного теста (действие playwright или именованный test.step)
   *  — живой лог «куда кликает». Обновляется событием `step`, сбрасывается на
   *  каждом `test-begin`. */
  currentStep?: string;
}

/**
 * Профиль эмуляции сети прогона. Пресеты (`offline`/`slow-3g`/`fast-3g`)
 * повторяют троттлинг DevTools; кастом — явные скорости (килобиты/с) и
 * латентность (мс). Применяется в e2e через CDP `Network.emulateNetworkConditions`
 * (только Chromium; для прочих движков — тихо пропускается). Отсутствие поля ⇒
 * без троттлинга (поведение прогона не меняется).
 */
export type RunNetworkProfile =
  | "offline"
  | "slow-3g"
  | "fast-3g"
  | { downloadKbps: number; uploadKbps: number; latencyMs: number };

/**
 * Состояние браузера, с которым запускается прогон (сброс кук/кэша, подмена
 * user-agent/локали/таймзоны/viewport, эмуляция сети). Пустые поля —
 * использовать дефолт профиля e2e. `viewport` в формате `"<ширина>x<высота>"`
 * (напр. `"1280x800"`).
 */
export interface RunBrowserState {
  clearCookies?: boolean;
  clearCache?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  /** Формат `"<ширина>x<высота>"`, напр. `"1280x800"`. */
  viewport?: string;
  /** Профиль эмуляции сети (см. `RunNetworkProfile`); отсутствует — без троттла. */
  network?: RunNetworkProfile;
  /**
   * Движок браузера (задача #31, именованные профили) — см. `QA_BROWSER_ENGINE`
   * в `packages/e2e/playwright.config.ts`. Не задан ⇒ дефолт e2e (chromium).
   */
  engine?: "chromium" | "firefox" | "webkit";
  /**
   * Канал chromium (`chrome`/`msedge`/…) — см. `QA_BROWSER_CHANNEL`. Имеет
   * смысл только при движке chromium — за осмысленность комбинации отвечает
   * вызывающий (см. e2e/playwright.config.ts), само поле не валидирует пару.
   */
  channel?: string;
  /**
   * Имя дескриптора устройства из реестра `devices` пакета `@playwright/test`
   * (напр. `"iPhone 15"`, `"Pixel 7"`) — см. `QA_DEVICE`. Подмешивает
   * viewport/UA/touch/deviceScaleFactor (и, без явного `engine`, «родной»
   * движок устройства).
   */
  device?: string;
}

/** Immutable target data captured when a run/agent session is created. */
export interface ExecutionTargetSnapshot {
  id: string;
  name: string;
  env: string;
  webUrl: string;
  /** Safety is attached to the concrete target, not inferred by the panel. */
  riskClass?: "safe" | "live";
  /** Origins that browser automation may visit without a separate approval. */
  allowedOrigins?: string[];
  apiUrl?: string;
  adminUrl?: string;
  endpoints?: Record<string, string>;
  sessionCookieName?: string;
  sessionCookieDomain?: string;
}

/**
 * Complete immutable execution identity. Runtime code must use this snapshot,
 * never the project that happens to be active later.
 */
export interface ExecutionContext {
  projectId: string;
  targetId: string;
  target: ExecutionTargetSnapshot;
  packRefs: Array<{ id: string; version: string }>;
  accountId?: string;
  accountRole?: VaultRole;
  sessionName?: string;
  browserProfile?: string;
  safetyMode: "safe" | "confirmed";
}

/** One immutable test/scenario head captured before a run enters the queue. */
export interface RunScenarioSnapshot {
  id: string;
  title: string;
  description?: string;
  kind?: "auto" | "semi" | "manual" | "custom" | "system";
  checks?: Array<{ text: string }>;
  steps?: Step[];
  sourceFile?: string;
  packId?: string;
  packVersion?: string;
  project?: string;
  line?: number;
}

/** Immutable source and execution identity for a queued run. */
export interface RunSnapshot {
  capturedAt: Date;
  suite?: string;
  scenarios: RunScenarioSnapshot[];
  executionContext?: ExecutionContext;
}

/**
 * Immutable selection from an imported test pack. It intentionally contains no
 * free-form Playwright args: the runner resolves only items in its inventory.
 */
export type ImmutablePackRunSelection = {
  packId: string;
  packVersion: string;
  selection:
    | { kind: "recommended" }
    | { kind: "all" }
    | { kind: "project"; project: string }
    | { kind: "file"; file: string; project?: string }
    | { kind: "test"; testId: string };
};

/** Документ прогона в qa_db.runs. */
export interface RunDoc {
  _id?: ObjectId;
  /** Человекочитаемый номер прогона (инкремент). */
  seq: number;
  suite: string;
  env: string;
  /**
   * Проект, которому принадлежит прогон (штампуется активным проектом на
   * момент создания, см. store/projects.ts). Опционально ради обратной
   * совместимости: доки без projectId (заведённые до «Проектов») трактуются
   * как принадлежащие ДЕФОЛТНОМУ проекту (см. belongsToActiveProject).
   */
  projectId?: string;
  /** Immutable project/target/account snapshot used by every execution path. */
  executionContext?: ExecutionContext;
  /**
   * Immutable description of what was requested at enqueue time. New run
   * details and repeats use this snapshot instead of a mutable catalog head.
   */
  snapshot?: RunSnapshot;
  /** Exact immutable pack selection, if this run came from an imported pack. */
  packSelection?: ImmutablePackRunSelection;
  /**
   * Явный список id сценариев каталога (запуск «выбранных сценариев»).
   * Если задан и непуст — раннер игнорирует suite и резолвит стадии по нему.
   */
  scenarios?: string[];
  /** Доп. платформы (QA_PLATFORMS) или пусто. */
  platforms: string;
  /**
   * Живой прогон (CDP screencast, вариант A: наблюдение вместо видео
   * постфактум). Раннер шлёт кадры экрана в live/hub.ts, панель смотрит их
   * через SSE (GET .../runs/:seq/live). Влияет только на форму стадий
   * исполнения (одна стадия, workers=1 — см. runner.ts), не на резолв
   * сценариев/suite.
   */
  live?: boolean;
  trigger: RunTrigger;
  status: RunStatus;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  stats?: { passed: number; failed: number; skipped: number; flaky: number };
  /** Живой прогресс прогона (наполняется событиями репортера по ходу). */
  progress?: RunProgress;
  perTest?: RunTestResult[];
  /** Каталог артефактов этого прогона (html-report, json). */
  artifactsPath?: string;
  /** Текст фатальной ошибки раннера (status=error). */
  errorMessage?: string;
  /**
   * Эталонный прогон (golden) для сравнения (диффа). На suite+env — не более
   * одного golden=true одновременно (см. POST /runs/:seq/golden).
   */
  golden?: boolean;
  /** Аккаунт vault, под которым гнать прогон (id/email; резолв — раннером). */
  accountId?: string;
  /** Роль выбранного аккаунта (user|admin). */
  accountRole?: VaultRole;
  /**
   * Имя именованной сессии аккаунта (см. VaultSessionDoc.name); пусто/не
   * задано ⇒ прежнее поведение (последняя валидная сессия по env+role+email).
   */
  sessionName?: string;
  /** Состояние браузера прогона (сброс кук/кэша, подмена ua/локали и т.п.). */
  browserState?: RunBrowserState;
  /**
   * Имя именованного профиля браузера (см. {@link BrowserProfileDoc.name},
   * задача #31), из которого резолвился `browserState` этого прогона —
   * хранится только для аудита/отображения в панели. Само слияние (профиль —
   * база, явный `browserState`/`network` побеждает поле-в-поле) выполняется
   * ОДИН раз в `Runner.enqueue` (см. `runner/browserProfile.ts`
   * `mergeBrowserState`) — результат уже лежит в `browserState` выше.
   */
  browserProfile?: string;
  /**
   * Таймауты прогона (см. `OverrideConfig.timeouts`) — переопределяют
   * process-level дефолты e2e (`QA_TIMEOUT_*`, см. packages/e2e/src/config.ts)
   * для дочернего процесса ЭТОГО прогона (см. runner/leases.ts timeoutsEnv).
   * Не задано ⇒ e2e берёт свои исторические дефолты (прежнее поведение).
   */
  timeouts?: OverrideConfig["timeouts"];
  /** Идентификатор раннера, взявшего прогон в работу (для параллельного раннера). */
  runnerId?: string;
  /** Момент захвата прогона раннером (аренда — для параллельного раннера). */
  leasedAt?: Date;
  /** Последний heartbeat раннера по прогону (для детекта зависших аренд). */
  heartbeatAt?: Date;
}

/** Уровень консольного сообщения браузера (см. RunEvent "console"). */
export type BrowserConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

/** Фаза SSE-потока браузера (см. RunEvent "sse"). */
export type BrowserSsePhase = "open" | "message" | "error" | "close";

/**
 * Полезная нагрузка события консоли браузера — то, что e2e-репортер шлёт в
 * `payload` события `console` (см. RunEvent). Чистый лог: в run/perTest не
 * попадает, только в run_events (см. applyRunEvents/toLogEntry).
 */
export interface BrowserConsolePayload {
  level: BrowserConsoleLevel;
  text: string;
  location?: string;
  scenarioId?: string;
}

/**
 * Полезная нагрузка сетевого события браузера — `payload` события `network`
 * (см. RunEvent). Чистый лог: в run/perTest не попадает.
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
  /** Заголовки запроса (F12-детали, #41): auth/cookie/secret МАСКИРУЮТСЯ на стороне e2e. */
  reqHeaders?: Record<string, string>;
  /** Заголовки ответа (#41): set-cookie/secret МАСКИРУЮТСЯ на стороне e2e. */
  respHeaders?: Record<string, string>;
  /** Превью тела запроса (#41): усечённое, без секретов (маскировка/трукейт в e2e). */
  reqBodyPreview?: string;
  /** Превью тела ответа (#41): усечённое (маскировка/трукейт в e2e). */
  respBodyPreview?: string;
}

/**
 * Полезная нагрузка события SSE-потока браузера — `payload` события `sse`
 * (см. RunEvent). Чистый лог: в run/perTest не попадает.
 */
export interface BrowserSsePayload {
  url: string;
  phase: BrowserSsePhase;
  eventName?: string;
  dataPreview?: string;
  bytes?: number;
  scenarioId?: string;
}

/**
 * Событие прогресса от репортера Playwright (POST .../runs/:seq/events).
 *
 * `run-begin` — начало стадии (присылает суммарный total стадии);
 * `test-begin` — старт теста (текущий указатель); `test-end` — завершение теста
 * (инкремент done + инкрементальная запись в perTest); `step` — текущий шаг
 * (для live-указателя `progress.currentStep`); `step-end` — запись в полный
 * журнал шагов прогона (run_events), присылается пачкой (см. parseRunEvents).
 *
 * `console`/`network`/`sse` — события браузерной наблюдаемости (консоль,
 * сетевые запросы, SSE-потоки), которые шлёт та же пачка репортера через тот
 * же `POST /internal/runs/:seq/events`. Это ЧИСТЫЙ лог (см. `toLogEntry`) —
 * прогресс/perTest прогона они не трогают, только пишутся в run_events
 * (см. `applyRunEvents`/`GET /runs/:seq/events`). `ts` — момент фиксации на
 * стороне браузера (epoch-мс), опционален; при отсутствии используется момент
 * применения события на control (как и у прочих типов).
 */
export type RunEvent =
  | { type: "run-begin"; total: number }
  | { type: "test-begin"; title: string; project: string; scenarioId?: string }
  | {
      type: "test-end";
      title: string;
      project: string;
      scenarioId?: string;
      status: RunTestResult["status"];
      durationMs: number;
      /** Индекс попытки (0 — первая, >0 — ретрай). Ретраи не инкрементят done. */
      retry?: number;
      error?: string;
    }
  | {
      /** Текущий шаг активного теста (клик/ввод/навигация или именованный
       *  test.step) — для живого лога «куда кликает». */
      type: "step";
      title: string;
      testTitle: string;
    }
  | {
      /** Полная запись журнала шагов (test.step или навигация/действие
       *  pw:api) — для GET /runs/:seq/log. */
      type: "step-end";
      testTitle: string;
      project: string;
      title: string;
      category: string;
      durationMs: number;
      /** Вложенность (0 — верхний уровень); control хранит только depth ≤ 2. */
      depth: number;
      error?: string;
    }
  | { type: "console"; ts?: number; payload: BrowserConsolePayload }
  | { type: "network"; ts?: number; payload: BrowserNetworkPayload }
  | { type: "sse"; ts?: number; payload: BrowserSsePayload };

// ── Полный журнал шагов прогона (run_events) ───────────────────────────────────

/**
 * Тип записи полного журнала шагов/наблюдаемости (qa_db.run_events).
 * `test-begin`/`test-end`/`step-end` — журнал шагов теста; `console`/
 * `network`/`sse` — браузерная наблюдаемость (см. RunEvent).
 */
export type RunEventLogType =
  "test-begin" | "test-end" | "step-end" | "console" | "network" | "sse";

/** Запись полного журнала шагов прогона (qa_db.run_events). */
export interface RunEventLogDoc {
  _id?: ObjectId;
  /** Номер прогона (RunDoc.seq). */
  seq: number;
  /** Момент применения события (для сортировки/диагностики; порядок — по _id). */
  ts: Date;
  type: RunEventLogType;
  /** Полезная нагрузка события (без поля `type`, оно вынесено отдельно). */
  payload: Record<string, unknown>;
}

/** Правка каталога поверх кода (qa_db.catalog_overrides). */
export interface CatalogOverrideDoc {
  _id?: ObjectId;
  projectId?: string;
  scenarioId: string;
  enabled?: boolean;
  quarantined?: boolean;
  note?: string;
  updatedAt: Date;
  updatedBy?: string;
}

// ── HITL (human-in-the-loop) ───────────────────────────────────────────────────

/** Вид запроса к человеку. */
export type HitlKind =
  "otp-email" | "otp-sms" | "confirm" | "credential" | "manual-check";

/** Статус HITL-промпта. */
export type HitlStatus = "pending" | "answered" | "expired" | "cancelled";

/** Запрос ввода человека (qa_db.hitl_prompts). */
export interface HitlPromptDoc {
  _id?: ObjectId;
  /** Номер прогона, из которого пришёл запрос (если есть). */
  runSeq?: number;
  kind: HitlKind;
  /** Текст запроса оператору (что ввести/подтвердить). */
  prompt: string;
  status: HitlStatus;
  /** Ответ оператора (для answered). */
  answer?: string;
  createdAt: Date;
  answeredAt?: Date;
  /** Момент, после которого pending переводится в expired. */
  expiresAt: Date;
  /** Кто ответил (id/имя оператора). */
  answeredBy?: string;
}

// ── Vault (аккаунты и сессии) ──────────────────────────────────────────────────
// Аккаунты/сессии vault скоупятся по проекту (см. store/projects.ts) — каждый
// проект = отдельный целевой стенд, аккаунты/тесты которого СВОИ, а не общий
// пул (решение владельца). Обратная совместимость: доки без projectId
// (заведённые до этого фикса) видны/резолвятся под ДЕФОЛТНЫМ проектом — см.
// vault/vault.ts (upsertAccount/listAccounts/saveSession/listSessions/
// getSession) и runner/sessionMaterialize.ts (резолв сессии прогона —
// СКОУП ПО ПРОЕКТУ ПРОГОНА, RunDoc.projectId, а не по текущему активному —
// он мог разойтись с ним к моменту фактического исполнения). Папки
// AccountGroupDoc ниже — по-прежнему НЕ скоупятся (вне рамок этого захода).

/** Роль аккаунта в тестах. */
export type VaultRole = "user" | "admin";

/**
 * Способ получения сессии аккаунта (для UI/аудита; на само хранение НЕ влияет —
 * все методы дают один артефакт storageState). См. дизайн менеджера сессий.
 */
export type VaultAuthMethod =
  | "password"
  | "otp"
  | "paste-token"
  | "oauth"
  | "tier-seed"
  | "admin-token"
  | "guest";

/** OAuth-провайдер (только при authMethod="oauth"). */
export type VaultOAuthProvider =
  "yandex" | "google" | "vk" | "ok" | "mail" | "telegram";

/** Тариф/подписка аккаунта. */
export type VaultPlan = "free" | "air" | "plus" | "pro";

/**
 * Тестовый аккаунт (qa_db.vault_accounts). Пароль хранится зашифрованным.
 * Поля ниже секции «расширение» — опциональны и аддитивны: старые документы
 * читаются как есть (недостающие поля трактуются дефолтами в коде).
 */
export interface VaultAccountDoc {
  _id?: ObjectId;
  env: string;
  role: VaultRole;
  email: string;
  /** Пароль в формате `v1:<iv>:<tag>:<ct>` (или открытым текстом в dev без ключа). */
  secretEnc?: string;
  note?: string;
  updatedAt: Date;
  // ── Расширение (менеджер сессий; всё опционально, обратносовместимо) ──
  /** Сервис/поверхность аккаунта (напр. "maracuya-web"). Пусто ⇒ "maracuya-web". */
  service?: string;
  /** Тариф/подписка. */
  plan?: VaultPlan;
  /** Папка/группа аккаунтов (ObjectId AccountGroupDoc); пусто ⇒ корень. */
  groupId?: string;
  /** Человекочитаемая метка ("Яндекс-аккаунт QA #3"). */
  label?: string;
  /** Как получают сессию (влияет на доступные действия в UI). */
  authMethod?: VaultAuthMethod;
  /** OAuth-провайдер (только при authMethod="oauth"). */
  oauthProvider?: VaultOAuthProvider;
  /** Логическое отключение без удаления. Пусто ⇒ "active". */
  status?: "active" | "disabled";
  /**
   * Проект-владелец (штампуется активным проектом при создании/upsert).
   * Опционально ради обратной совместимости — см. RunDoc.projectId. Уникальность
   * теперь (env, role, email, projectId) — см. store/mongo.ts.
   */
  projectId?: string;
}

/**
 * Сохранённая сессия Playwright (qa_db.vault_sessions). storageState зашифрован.
 * Поддерживает МНОЖЕСТВЕННЫЕ именованные сессии на аккаунт: уникальность —
 * (env, role, email, name); `name=""` (или отсутствие) = основная сессия
 * (обратная совместимость со старым upsert по тройке).
 */
export interface VaultSessionDoc {
  _id?: ObjectId;
  env: string;
  role: VaultRole;
  email: string;
  /** JSON storageState Playwright в формате `v1:<iv>:<tag>:<ct>`. */
  storageStateEnc: string;
  createdAt: Date;
  /** Последний момент успешной проверки сессии. */
  lastOkAt?: Date;
  /** Помечена невалидной (протухла) — не использовать. */
  invalid?: boolean;
  // ── Расширение (множественные именованные сессии + метаданные) ──
  /** Имя сессии в рамках аккаунта; "" (или отсутствие) = основная. */
  name?: string;
  /** Подпись для UI. */
  label?: string;
  /** Каким методом захвачена (аудит/UX). */
  authMethod?: VaultAuthMethod;
  /** Какой сервис/домены покрывает. */
  service?: string;
  /** Момент захвата (= createdAt по смыслу; явное имя из ТЗ). */
  capturedAt?: Date;
  /** Предполагаемое протухание (если известно; иначе — пробинг). */
  expiresAt?: Date;
  /** Последняя проверка живости (пробинг). */
  lastProbeAt?: Date;
  /** Домены, присутствующие в storageState (для UI «кросс-сервис»). */
  domains?: string[];
  /**
   * Проект-владелец (штампуется активным проектом при создании). Опционально
   * ради обратной совместимости — см. RunDoc.projectId. Уникальность теперь
   * (env, role, email, name, projectId) — см. store/mongo.ts.
   */
  projectId?: string;
}

/**
 * Папка/группа тестовых аккаунтов (qa_db.account_groups) — по образцу
 * {@link CatalogGroupDoc}. Связь с аккаунтом — через VaultAccountDoc.groupId.
 */
export interface AccountGroupDoc {
  _id?: ObjectId;
  name: string;
  note?: string;
  createdAt: Date;
}

// ── Known issues (аннотация известных проблем на упавших тестах) ───────────────

/**
 * Известная проблема теста (qa_db.known_issues). Удаление — только логическое
 * (active:false); физически документы не удаляются (история решений).
 */
export interface KnownIssueDoc {
  _id?: ObjectId;
  projectId?: string;
  /** testId теста (scenarioId либо `title::project` — см. analytics/key.ts). */
  testId: string;
  reason: string;
  link?: string;
  createdAt: Date;
  active: boolean;
}

// ── Кастомные сценарии (создание тестов без кода) ──────────────────────────────

/**
 * Кастомный сценарий (qa_db.custom_scenarios): «голова» теста, собранная из
 * белого списка шаблонных шагов без написания кода. Удаление — только архив
 * (archived:true), чтобы не ломать историю прогонов.
 */
export interface CustomScenarioDoc {
  _id?: ObjectId;
  /** Стабильный id вида `custom.<slug>`. */
  id: string;
  title: string;
  description?: string;
  /** Шаги из белого списка шаблонов (@qa/catalog). */
  steps: Step[];
  /** Наборы (обычно ["custom"]). */
  suites: string[];
  /** Политика прогона по окружениям. */
  envPolicy: Record<string, string>;
  archived: boolean;
  /** Версия (инкрементируется при каждом PUT). */
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Проект-владелец (штампуется активным проектом при создании). Опционально
   * ради обратной совместимости — см. RunDoc.projectId.
   */
  projectId?: string;
}

// ── Проектные тестовые данные ───────────────────────────────────────────────

/** Метаданные бинарного fixture. Само содержимое живёт в защищённом volume. */
export interface TestAssetDoc {
  _id?: ObjectId;
  /** Непрозрачный id, который разрешено хранить в DSL-шаге `upload_asset`. */
  id: string;
  projectId: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  /** Относительный ключ внутри QA_TEST_ASSETS_DIR; наружу не отдаётся. */
  storageKey: string;
  source: "uploaded" | "generated";
  lifecycle: "library" | "temporary";
  /** Временные assets удаляются только если не закреплены сценарием. */
  expiresAt?: Date;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ── LLM-диагноз падений (кэш) ──────────────────────────────────────────────────

/**
 * Кэш LLM-диагноза упавшего теста (qa_db.ai_diagnoses). Ключ — (runSeq, testId):
 * повторный запрос отдаётся из кэша без обращения к LLM. Наполняется и
 * авто-триггером на failed-прогонах (см. llm/autoDiagnose.ts), и ручным
 * `POST /ai/diagnose`.
 *
 * Структурные поля (cause/failedStep/suggestion/confidence/likelyKnownIssue) —
 * «ИИ-диагноз v2» (см. llm/diagnose.ts). Они ОПЦИОНАЛЬНЫ ради обратной
 * совместимости со старыми документами (там их нет — только `diagnosis`,
 * текстовое summary, как в v1).
 */
export interface AiDiagnosisDoc {
  _id?: ObjectId;
  runSeq: number;
  /** testId теста (scenarioId либо `title::project`). */
  testId: string;
  /**
   * Текстовое summary диагноза. Для структурного диагноза v2 — собрано из
   * cause+failedStep+suggestion; при фолбэке (модель не вернула валидный
   * JSON даже после ретрая) — сырой текст ответа LLM целиком.
   */
  diagnosis: string;
  model: string;
  createdAt: Date;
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

// ── LLM-подключения и маршруты ──────────────────────────────────────────────

/** Область LLM-настройки: общая для платформы или активного QA-проекта. */
export type LlmScope = "platform" | "project";

/** Режим вызова: обычный или усиленный (обратная совместимость с `pro:true`). */
export type LlmTier = "standard" | "advanced";

/** Существующие LLM-функции control-plane; default — общая настройка. */
export type LlmFeature = "default" | "draft" | "agent" | "diagnose";

/** Зашифрованное подключение к провайдеру или агрегатору. */
export interface LlmConnectionDoc {
  _id?: ObjectId;
  scope: LlmScope;
  /** Обязателен только при scope=project. */
  projectId?: string;
  providerId: string;
  name: string;
  /** Базовый URL preset либо явно разрешённого custom-подключения. */
  baseUrl: string;
  /** API-ключ, зашифрованный AES-256-GCM. Никогда не отдаётся HTTP API. */
  secretEnc: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastCheckedAt?: Date;
  lastCheck?: {
    ok: boolean;
    message: string;
    modelId?: string;
    resolvedModelId?: string;
    latencyMs?: number;
    contractVersion?: number;
  };
}

/** Снимок каталога моделей одного подключения. */
export interface LlmModelSnapshotDoc {
  _id?: ObjectId;
  connectionId: string;
  modelId: string;
  name: string;
  capabilities?: string[];
  /** true только если это достоверно сообщил upstream. */
  free?: boolean;
  source: "upstream" | "manual";
  refreshedAt: Date;
}

/** Один явный маршрут (основной либо fallback) для LLM-функции. */
export interface LlmRouteRef {
  connectionId: string;
  modelId: string;
}

/** Политика выбора модели. routes[0] — основной, остальные — явные fallback. */
export interface LlmPolicyDoc {
  _id?: ObjectId;
  scope: LlmScope;
  projectId?: string;
  feature: LlmFeature;
  tier: LlmTier;
  routes: LlmRouteRef[];
  updatedAt: Date;
}

// ── Расписания и вебхуки ───────────────────────────────────────────────────────

/**
 * Расписание автозапуска прогона (qa_db.schedules). Cron-выражение задаёт
 * периодичность; suite ИЛИ scenarios определяют, что гонять (см. RunDoc).
 * `webhookUrl` (если задан) — куда постить результат прогона по завершении.
 */
export interface ScheduleDoc {
  _id?: ObjectId;
  /** Owning project; legacy documents without it belong to the default project. */
  projectId?: string;
  name: string;
  /** Cron-выражение периодичности (напр. `"0 6 * * *"`). */
  cron: string;
  suite?: string;
  env: string;
  scenarios?: string[];
  accountId?: string;
  accountRole?: VaultRole;
  sessionName?: string;
  browserProfile?: string;
  browserState?: RunBrowserState;
  executionContext?: ExecutionContext;
  enabled: boolean;
  /** URL для постинга результата прогона (опционально). */
  webhookUrl?: string;
  createdAt: Date;
  updatedAt: Date;
  /** Момент последнего автозапуска по расписанию. */
  lastRunAt?: Date;
  /** seq последнего запущенного по расписанию прогона. */
  lastRunSeq?: number;
}

/** Подписка на вебхуки (qa_db.webhooks): куда и по каким событиям слать нотификации. */
export interface WebhookDoc {
  _id?: ObjectId;
  url: string;
  /** Список событий, на которые подписан вебхук (напр. `["run.finished"]`). */
  events: string[];
  /** Секрет для подписи payload (опционально). */
  secret?: string;
  enabled: boolean;
  createdAt: Date;
}

// ── Визуальные эталоны (visual baselines) ──────────────────────────────────────

/**
 * Эталонный скриншот для визуального сравнения (qa_db.visual_baselines).
 * Картинка хранится base64. Уникальность — по (name, env, projectId).
 */
export interface VisualBaselineDoc {
  _id?: ObjectId;
  /** Owning project; legacy documents without it belong to the default project. */
  projectId?: string;
  name: string;
  env?: string;
  /** PNG/JPEG в base64. */
  dataBase64: string;
  createdAt: Date;
  updatedAt: Date;
}

// ── Пользовательские папки каталога ────────────────────────────────────────────

/**
 * Пользовательская папка (группа) каталога сценариев (qa_db.catalog_groups).
 * Позволяет раскладывать сценарии по своим папкам поверх структуры кода.
 * Уникальность — по (projectId, name). Старые записи без projectId при
 * старте control-plane безопасно относятся к дефолтному проекту.
 */
export interface CatalogGroupDoc {
  _id?: ObjectId;
  /** Проект-владелец; у legacy-документов досеивается при подключении к Mongo. */
  projectId?: string;
  name: string;
  note?: string;
  createdAt: Date;
}

// ── Именованные наборы сценариев («Мои наборы») ────────────────────────────────

/**
 * Именованный запускаемый набор сценариев (qa_db.scenario_groups) — «Мои
 * наборы» в панели. В ОТЛИЧИЕ от {@link CatalogGroupDoc} (папка для раскладки
 * своих тестов по каталогу) это гибкий СПИСОК id сценариев для быстрого
 * запуска одной кнопкой (аналог suite, но заданный пользователем без правки
 * кода). Уникальность — по name (слаг). Каждый id в `scenarioIds` — либо
 * кастомный (`custom.*`), либо существующий в catalog.json (см. валидацию в
 * http/routes/scenarioGroups.ts).
 */
export interface ScenarioGroupDoc {
  _id?: ObjectId;
  /** Слаг вида [a-z0-9-]+ — стабильный идентификатор набора (не меняется PUT). */
  name: string;
  /** Человекочитаемое название («Смоук перед релизом»). */
  title: string;
  /** Id сценариев каталога, входящих в набор (непустой). */
  scenarioIds: string[];
  createdAt: Date;
  updatedAt: Date;
  /**
   * Проект-владелец (штампуется активным проектом при создании). Опционально
   * ради обратной совместимости — см. RunDoc.projectId.
   */
  projectId?: string;
  /**
   * Переопределения конфига запуска НА КОНКРЕТНЫЙ сценарий набора (ключ —
   * id сценария из `scenarioIds`). Сценарии без записи (или весь набор при
   * отсутствии `overrides`) используют дефолты запуска (тело запроса) —
   * простое поведение «весь набор под одним аккаунтом» не меняется.
   * Аддитивно/опционально ради обратной совместимости. См. валидацию и
   * fan-out группировку в http/routes/scenarioGroups.ts.
   */
  overrides?: Record<string, OverrideConfig>;
}

/**
 * Переопределение конфига запуска для одного сценария внутри набора (см.
 * `ScenarioGroupDoc.overrides`). Каждое поле независимо: не заданное —
 * наследуется из дефолтов запуска (тело `POST /groups/:name/run`).
 *
 * `env`/`accountId`/`role`/`sessionName`/`network` — то, что физически нельзя
 * смешать в ОДНОМ Playwright-прогоне (один storageState/одна эмуляция сети на
 * процесс), поэтому сценарии с различающимся ЭФФЕКТИВНЫМ конфигом по этим
 * полям разносятся fan-out'ом по разным прогонам (см. `runFanOut` в
 * http/routes/scenarioGroups.ts). `platforms` — туда же (тоже per-run env,
 * см. `RunDoc.platforms`/QA_PLATFORMS).
 *
 * `timeouts` переопределяет process-level `QA_TIMEOUT_*` e2e (см.
 * packages/e2e/src/config.ts) для дочернего процесса, в который попал этот
 * сценарий (прокидывается через `RunDoc.timeouts` → `runner/leases.ts`
 * `timeoutsEnv`, см. код-ревью #32). Поскольку таймауты — process-level (один
 * набор на ВЕСЬ дочерний процесс playwright), они УЧАСТВУЮТ в группировке
 * fan-out (см. `EffectiveScenarioConfig`/`configKey` в
 * http/routes/scenarioGroups.ts): сценарии с различающимся `timeouts`
 * разносятся по разным прогонам, как и `env`/`accountId`/`role`/
 * `sessionName`/`network`.
 */
export interface OverrideConfig {
  env?: string;
  platforms?: string;
  accountId?: string;
  role?: VaultRole;
  sessionName?: string;
  network?: RunNetworkProfile;
  timeouts?: {
    test?: number;
    action?: number;
    navigation?: number;
    expect?: number;
    element?: number;
    chatReply?: number;
    download?: number;
  };
}

// ── Именованные профили браузера («Профили браузера», задача #31) ──────────────

/**
 * Именованный переиспользуемый профиль настроек браузера
 * (qa_db.browser_profiles). Прогон может сослаться на профиль по имени
 * (`RunDoc.browserProfile`) вместо того, чтобы явно повторять
 * viewport/engine/network и т.п. в каждом запросе — резолв и слияние с
 * явным `browserState` прогона см. `runner/browserProfile.ts`
 * `mergeBrowserState` (профиль — БАЗА, явное значение побеждает поле-в-поле).
 *
 * Все «браузерные» поля ОПЦИОНАЛЬНЫ — профиль переопределяет только то, что в
 * нём задано (пустой профиль == профиль без эффекта). `viewport` здесь —
 * СТРУКТУРНЫЙ объект (а не строка `"WIDTHxHEIGHT"`, как в
 * {@link RunBrowserState.viewport}) — конвертация в строку происходит в
 * `browserProfileToState` (runner/browserProfile.ts).
 *
 * Уникальность — по (name, projectId), тот же паттерн, что и у
 * {@link ScenarioGroupDoc} (см. код-ревью FIX4 / store/mongo.ts): доки без
 * `projectId` (сид builtin-профилей — см. store/browserProfiles.ts) видны
 * под ДЕФОЛТНЫМ проектом (обратная совместимость, см. store/projects.ts).
 */
export interface BrowserProfileDoc {
  _id?: ObjectId;
  /** Слаг вида [a-z0-9-]+ — стабильный идентификатор профиля (не Mongo _id). */
  name: string;
  /** Человекочитаемое название («iPhone 15», «Медленная 3G»). */
  title: string;
  engine?: "chromium" | "firefox" | "webkit";
  channel?: string;
  device?: string;
  viewport?: { width: number; height: number };
  network?: RunNetworkProfile;
  clearCache?: boolean;
  clearCookies?: boolean;
  /**
   * Проект-владелец (штампуется активным проектом при создании через CRUD;
   * сид builtin-профилей штампуется ИМЕННО дефолтным — см.
   * store/browserProfiles.ts `ensureBuiltinBrowserProfiles`). Опционально
   * ради обратной совместимости — см. `RunDoc.projectId`.
   */
  projectId?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ── ИИ-агент сборки автотест-сценариев (ручной tool-loop) ──────────────────────

/** Статус сессии ИИ-агента. */
export type AiAgentSessionStatus =
  | "running"
  | "paused"
  | "manual"
  | "approval_required"
  | "done"
  | "stopped"
  | "error";

/** Safe fixture metadata kept with an agent session. Never contains code, bytes or paths. */
export interface AiAgentGeneratedAssetMeta {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  source: "generated";
  lifecycle: "library" | "temporary";
  expiresAt?: Date;
}

/**
 * Сессия ИИ-агента сборки сценария (qa_db.ai_agent_sessions). Заводится сразу
 * при `POST /ai/agent` (status:"running"), исполнение идёт асинхронно —
 * прогресс наполняет {@link AiAgentEventDoc}, сюда пишется только финал.
 */
export interface AiAgentSessionDoc {
  _id?: ObjectId;
  /** Owning project; legacy documents without it belong to the default project. */
  projectId?: string;
  /** Стабильный id сессии (случайный, для URL/поллинга панелью). */
  sessionId: string;
  status: AiAgentSessionStatus;
  /** Исходное описание намерения на русском (если задано). */
  description?: string;
  /** Целевая страница, с которой стоит начать (если задана). */
  url?: string;
  /** Окружение, в котором агент гоняет dry_run-прогоны. */
  env: string;
  pro: boolean;
  /** Выбранный QA-аккаунт агента; секреты/cookie в документ не попадают. */
  accountId?: string;
  accountRole?: VaultRole;
  sessionName?: string;
  /** Explicit assets selected for this agent run; no file paths or body are persisted. */
  assetIds?: string[];
  /** How generated test files are authorised for this one session. */
  fixtureMode?: "auto" | "ask";
  /** Files generated by the agent, represented only by safe display metadata. */
  generatedAssets?: AiAgentGeneratedAssetMeta[];
  executionContext?: ExecutionContext;
  createdAt: Date;
  updatedAt: Date;
  finishedAt?: Date;
  /** Итоговые шаги (только при status:"done"). */
  steps?: Step[];
  /** Итоговое резюме на русском (только при status:"done"). */
  summary?: string;
  /** Причина остановки цикла (см. `AgentStopReason` в llm/agentLoop.ts). */
  stopReason?: string;
  /** Пояснение к причине остановки (диагностика для человека). */
  detail?: string;
  /** Текст фатальной ошибки (status:"error", неожиданное исключение цикла). */
  errorMessage?: string;
}

/**
 * Одно событие живого лога сессии ИИ-агента (qa_db.ai_agent_events) — по
 * образцу {@link RunEventLogDoc}. `seq` — монотонный номер события В РАМКАХ
 * сессии (не глобальный), проставляется циклом при записи.
 */
export interface AiAgentEventDoc {
  _id?: ObjectId;
  sessionId: string;
  seq: number;
  ts: Date;
  /** Тип события (см. `AgentEvent["type"]` в llm/agentLoop.ts). */
  type: string;
  payload: Record<string, unknown>;
}

// ── Атомарные счётчики ─────────────────────────────────────────────────────────

/**
 * Атомарный счётчик (qa_db.counters). Используется для монотонной выдачи
 * номеров прогонов (`_id:"runSeq"`) через findOneAndUpdate+$inc — без гонок
 * при параллельной постановке в очередь (см. Store.nextRunSeq).
 */
export interface SeqCounterDoc {
  _id: string;
  value: number;
}

// ── Проекты и профили целей (мульти-проектный фундамент) ───────────────────────

/**
 * Провайдер источника логов цели (задача #42 — платформа НЕ привязана к
 * Grafana/Loki: «у кого-то Grafana, у кого-то другое»). `"none"` — логи для
 * этой цели ЯВНО выключены (в отличие от отсутствия `logSource` вовсе, что
 * трактуется как «конфига нет — фолбэк на process-env», см.
 * `observability/resolveLogSource.ts`). Регистр реализаций —
 * `observability/providers.ts` (добавление нового провайдера — новая запись
 * в реестре, без правки резолвера/роута).
 */
export type LogSourceProvider = "grafana-loki" | "loki" | "none";

/**
 * Конфигурация источника логов ОДНОЙ цели проекта (аддитивно/опционально на
 * {@link TargetProfile} — старые цели без поля читаются как «конфига нет»,
 * см. {@link TargetProfile.logSource}).
 *
 * Поля специфичны по провайдеру (см. `observability/providers.ts`):
 *  - `grafana-loki`: `url` (база Grafana), `datasourceUid`, `user`/`password`
 *    (basic-auth) — запрос идёт через `{url}/api/datasources/proxy/uid/{uid}/…`.
 *  - `loki`: `url` (база Loki), `user`/`password` опциональны (запрос идёт
 *    напрямую в `{url}/loki/api/v1/…`, без Grafana).
 *  - `"none"`: остальные поля игнорируются.
 */
export interface LogSourceConfig {
  provider: LogSourceProvider;
  /** База Grafana (`grafana-loki`) или база Loki (`loki`). */
  url?: string;
  /** Basic-auth логин (нужен для `grafana-loki`; опционален для `loki`). */
  user?: string;
  /**
   * Legacy plaintext password. New writes MUST NOT persist this field: the
   * projects route stores `passwordEnc` through Vault instead. It remains
   * readable only for a one-time compatible migration of existing documents.
   */
  password?: string;
  /** AES-GCM vault envelope of the Basic-auth password; never returned by HTTP. */
  passwordEnc?: string;
  /** UID датасорса Loki в Grafana (нужен только для `grafana-loki`). */
  datasourceUid?: string;
  /** Имя лейбла сервиса в LogQL-селекторе; пусто ⇒ дефолт `"service_name"`. */
  serviceLabel?: string;
  /**
   * Имя контейнера api-gateway стенда (справочно/для будущих провайдеров —
   * напр. чтения логов напрямую из docker без Loki вовсе); текущими
   * провайдерами (`grafana-loki`/`loki`) не используется.
   */
  gatewayContainer?: string;
  /** Доп. статические лейблы LogQL-селектора (`{k="v", ...}`), помимо сервиса. */
  extraLabels?: Record<string, string>;
  /**
   * Признак «пароль сохранён» (только для КЛИЕНТСКИХ ответов, см.
   * `http/routes/projects.ts` `redactTarget`) — сам пароль в ответе
   * отсутствует, но UI должен знать, что поле непустое, не показывая/не
   * перезапрашивая его заново. В документе Mongo это поле НЕ хранится
   * (проставляется только при редактировании HTTP-ответа).
   */
  passwordSet?: boolean;
}

/**
 * Профиль цели (стенда) проекта: адреса шлюза/фронтенда/админки + метаданные
 * куки сессии. Раньше это был хардкод BUILTIN в vault/gatewayTarget.ts —
 * теперь данные, привязанные к проекту (см. {@link ProjectDoc.targets}).
 */
export interface TargetProfile {
  /** Стабильный id цели в рамках проекта (не Mongo _id — плоская строка). */
  id: string;
  /** Человекочитаемое имя цели («Прод», «Дев», «Локалка»). */
  name: string;
  /** Имя окружения (dev/prod/local/…) — используется для резолва по env. */
  env: string;
  /**
   * User-facing safety classification. Legacy targets are interpreted as
   * live only when env=prod; every other legacy target is safe.
   */
  riskClass?: "safe" | "live";
  /** Additional trusted origins for SSO/popups. webUrl origin is implicit. */
  allowedOrigins?: string[];
  /** URL веб-фронтенда стенда. */
  webUrl: string;
  /** Базовый URL API-шлюза; для обычного web-проекта необязателен. */
  apiUrl?: string;
  /** URL админки стенда (опционально). */
  adminUrl?: string;
  /** Имя сессионной куки (опционально; см. vault/gatewayProbe.ts). */
  sessionCookieName?: string;
  /** Домен сессионной куки (опционально). */
  sessionCookieDomain?: string;
  /** Дополнительные именованные endpoint-ы domain pack. */
  endpoints?: Record<string, string>;
  note?: string;
  /**
   * Конфигурация источника логов ЭТОЙ цели (задача #42). Опционально/аддитивно
   * ради обратной совместимости: цели без поля резолвятся через
   * `observability/resolveLogSource.ts` фолбэком на process-env
   * (`QA_LOKI_*`/`QA_GRAFANA_*`) — прежнее поведение не меняется.
   */
  logSource?: LogSourceConfig;
}

/**
 * Проект (qa_db.projects) — верхнеуровневая единица мульти-проектности:
 * держит НЕСКОЛЬКО {@link TargetProfile} («два лучше»), одна из которых
 * активна (`activeTargetId`). Документы без явного projectId в других
 * коллекциях (runs/custom_scenarios/scenario_groups) трактуются как
 * принадлежащие ДЕФОЛТНОМУ проекту (`isDefault:true`, см. store/projects.ts).
 */
export interface ProjectDoc {
  _id?: ObjectId;
  name: string;
  note?: string;
  createdAt: Date;
  targets: TargetProfile[];
  /** Enabled compile-time packs. generic-web is implicit and always enabled. */
  packRefs?: Array<{ id: string; version: string }>;
  /** Internal bootstrap marker for the neutral, first-run project. */
  bootstrap?: "neutral-default-v1";
  /** Id активной цели проекта (см. TargetProfile.id); пусто = целей ещё нет. */
  activeTargetId?: string;
  /**
   * Нейтральный дефолтный проект, сеемый автоматически при первом обращении
   * (см. ensureDefaultProject) — ровно один такой проект. Нельзя удалить
   * (см. DELETE /projects/:id).
   */
  isDefault?: boolean;
}

/**
 * Синглтон-настройка активного проекта (qa_db.settings, документ `_id:"active"`).
 * Держит id (строкой) текущего активного {@link ProjectDoc}.
 */
export interface ActiveProjectSettingDoc {
  _id: "active";
  projectId: string;
}

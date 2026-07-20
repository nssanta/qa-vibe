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
  type: "panel" | "bot" | "cron" | "api";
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
}

/** Документ прогона в qa_db.runs. */
export interface RunDoc {
  _id?: ObjectId;
  /** Человекочитаемый номер прогона (инкремент). */
  seq: number;
  suite: string;
  env: string;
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
}

/**
 * Событие прогресса от репортера Playwright (POST .../runs/:seq/events).
 *
 * `run-begin` — начало стадии (присылает суммарный total стадии);
 * `test-begin` — старт теста (текущий указатель); `test-end` — завершение теста
 * (инкремент done + инкрементальная запись в perTest).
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
      error?: string;
    };

/** Правка каталога поверх кода (qa_db.catalog_overrides). */
export interface CatalogOverrideDoc {
  _id?: ObjectId;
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

/** Роль аккаунта в тестах. */
export type VaultRole = "user" | "admin";

/** Тестовый аккаунт (qa_db.vault_accounts). Пароль хранится зашифрованным. */
export interface VaultAccountDoc {
  _id?: ObjectId;
  env: string;
  role: VaultRole;
  email: string;
  /** Пароль в формате `v1:<iv>:<tag>:<ct>` (или открытым текстом в dev без ключа). */
  secretEnc?: string;
  note?: string;
  updatedAt: Date;
}

/** Сохранённая сессия Playwright (qa_db.vault_sessions). storageState зашифрован. */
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
}

// ── Known issues (аннотация известных проблем на упавших тестах) ───────────────

/**
 * Известная проблема теста (qa_db.known_issues). Удаление — только логическое
 * (active:false); физически документы не удаляются (история решений).
 */
export interface KnownIssueDoc {
  _id?: ObjectId;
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
}

// ── LLM-диагноз падений (кэш) ──────────────────────────────────────────────────

/**
 * Кэш LLM-диагноза упавшего теста (qa_db.ai_diagnoses). Ключ — (runSeq, testId):
 * повторный запрос отдаётся из кэша без обращения к LLM.
 */
export interface AiDiagnosisDoc {
  _id?: ObjectId;
  runSeq: number;
  /** testId теста (scenarioId либо `title::project`). */
  testId: string;
  diagnosis: string;
  model: string;
  createdAt: Date;
}

/**
 * Конфигурация control-plane. Единственный источник — переменные окружения
 * (конвенция tools-service: никакого dotenv в рантайме, env задаёт compose).
 */
export interface Config {
  /** Порт HTTP-сервера. */
  port: number;
  /** Explicit socket override for loopback-published container deployments. */
  listenHost?: "127.0.0.1" | "0.0.0.0";
  /** Mongo URI для qa_db (runs, queue, overrides, hitl, vault). */
  mongoUri: string;
  /** Имя базы данных. */
  dbName: string;
  /** Внутренний секрет (X-Internal-Secret) для служебных ручек. */
  internalSecret: string;
  /** Каталог артефактов прогонов (HTML-отчёты, трейсы). */
  artifactsDir: string;
  /** Постоянное хранилище project-scoped тестовых файлов. */
  testAssetsDir: string;
  /** Лимит одного uploaded/generated fixture в байтах. */
  testAssetMaxBytes: number;
  /** Суммарный лимит активных test-assets одного проекта в байтах. */
  testAssetProjectMaxBytes: number;
  /** Internal broker for constrained generated fixtures; empty disables it. */
  fixtureSandboxUrl: string;
  /** Корень workspace @qa/e2e (откуда спавнится playwright). */
  e2eDir: string;
  /** Сколько последних прогонов хранить с артефактами. */
  retentionRuns: number;
  /** Cron-выражение ежедневного прогона (пусто = не планировать). */
  dailyCron: string;
  /** Окружение ежедневного прогона (local|dev|prod). */
  dailyEnv: string;
  /** Ключ шифрования vault (hex 64 символа = 32 байта; пусто = открытый режим для локалки). */
  vaultKey: string;
  /** Дефолтный таймаут HITL-промпта, мс. */
  hitlTimeoutMs: number;
  /** Каталог собранной веб-панели (dist @qa/panel); пусто = не раздавать. */
  panelDir: string;
  /**
   * local: панель/API доступны только через loopback и без браузерного секрета.
   * proxy: внешний gateway обязан server-side подставлять INTERNAL_SECRET.
   */
  panelAccessMode: "local" | "proxy";
  /** Максимум одновременных прогонов раннера (параллельность; default 1). */
  maxConcurrentRuns: number;
  /** LLM для QA-фич (черновик сценария, диагноз падений). */
  llm: LlmConfig;
  /** Точные hostname, разрешённые для Custom OpenAI-compatible endpoint. */
  llmCustomHostAllowlist: string[];
  /**
   * Авто-диагноз LLM упавших тестов при завершении прогона со статусом failed
   * (см. llm/autoDiagnose.ts) — фоновый, без нажатия кнопки. Default true;
   * выключить — `QA_AUTO_DIAGNOSE=0` (напр. если LLM дорогой/шумит логами).
   */
  autoDiagnose: boolean;
  /** «Зрение» ИИ-агента сборки сценариев — клиент web-search-engine. */
  webFetch: WebFetchConfig;
  /**
   * Таймаут поллинга `dry_run`-прогона ИИ-агента, мс. ОГРАНИЧЕНИЕ: очередь
   * раннера общая (см. QA_MAX_CONCURRENT_RUNS, default 1) — при занятой
   * очереди dry_run может ждать долго. Отдельный фаст-лейн для агентных
   * dry_run-прогонов — вне рамок этой задачи.
   */
  agentDryRunTimeoutMs: number;
}

/**
 * Настройки клиента «зрения» ИИ-агента (web-search-engine). Пустой baseUrl =
 * тул `web_fetch` недоступен (агент опирается на `inspect`/`dry_run`).
 */
export interface WebFetchConfig {
  baseUrl: string;
  /** Внутренний токен сервиса (X-Service-Token); пусто = без заголовка. */
  token: string;
}

/**
 * Настройки LLM для QA-фич. Модель дефолтная и «pro» — оба OpenAI-совместимые
 * vLLM-эндпоинты (см. packages/e2e/.env). Пустой baseUrl = LLM-фичи выключены.
 */
export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Опциональная «pro»-модель (мощнее/дороже); пусто = использовать дефолт. */
  proBaseUrl: string;
  proApiKey: string;
  proModel: string;
}

/** Прочитать строку с дефолтом. */
function str(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const v = env[name];
  return v === undefined || v === "" ? fallback : v;
}

/**
 * Прочитать булево значение с дефолтом. Ложь: "0"/"false"/"no"/"off"
 * (регистр не важен); всё остальное непустое трактуется как истина.
 */
function bool(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: boolean,
): boolean {
  const v = env[name];
  if (v === undefined || v.trim() === "") return fallback;
  return !["0", "false", "no", "off"].includes(v.trim().toLowerCase());
}

/**
 * Загружает конфигурацию из env с валидацией.
 *
 * @param env Словарь окружения (по умолчанию process.env).
 * @returns Конфигурация control-plane.
 * @throws Error при невалидном порте.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(str(env, "PORT", "8080"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Невалидный PORT: ${env.PORT}`);
  }
  const listenHost = str(env, "QA_LISTEN_HOST", "");
  if (
    listenHost !== "" &&
    listenHost !== "127.0.0.1" &&
    listenHost !== "0.0.0.0"
  ) {
    throw new Error(`Невалидный QA_LISTEN_HOST: ${listenHost}`);
  }
  const internalSecret = str(env, "INTERNAL_SECRET", "");
  const panelAccessMode = str(
    env,
    "QA_PANEL_ACCESS_MODE",
    "local",
  ).toLowerCase();
  if (panelAccessMode !== "local" && panelAccessMode !== "proxy") {
    throw new Error(`Невалидный QA_PANEL_ACCESS_MODE: ${panelAccessMode}`);
  }
  if (panelAccessMode === "local" && internalSecret !== "") {
    throw new Error(
      "QA_PANEL_ACCESS_MODE=local требует пустой INTERNAL_SECRET; доступ ограничивается loopback",
    );
  }
  if (panelAccessMode === "proxy" && internalSecret === "") {
    throw new Error(
      "QA_PANEL_ACCESS_MODE=proxy требует непустой INTERNAL_SECRET",
    );
  }
  return {
    port,
    ...(listenHost ? { listenHost } : {}),
    mongoUri: str(env, "QA_MONGO_URI", "mongodb://127.0.0.1:27017"),
    dbName: str(env, "QA_DB_NAME", "qa_db"),
    internalSecret,
    artifactsDir: str(env, "QA_ARTIFACTS_DIR", "./artifacts"),
    testAssetsDir: str(env, "QA_TEST_ASSETS_DIR", "./test-assets"),
    testAssetMaxBytes: Number(str(env, "QA_TEST_ASSET_MAX_BYTES", "26214400")),
    testAssetProjectMaxBytes: Number(
      str(env, "QA_TEST_ASSET_PROJECT_MAX_BYTES", "262144000"),
    ),
    fixtureSandboxUrl: str(env, "QA_FIXTURE_SANDBOX_URL", ""),
    e2eDir: str(env, "QA_E2E_DIR", "../e2e"),
    retentionRuns: Number(str(env, "QA_RETENTION_RUNS", "30")),
    dailyCron: str(env, "QA_DAILY_CRON", ""),
    dailyEnv: str(env, "QA_DAILY_ENV", "dev"),
    vaultKey: str(env, "QA_VAULT_KEY", ""),
    hitlTimeoutMs: Number(str(env, "QA_HITL_TIMEOUT_MS", "300000")),
    panelDir: str(env, "QA_PANEL_DIR", "../panel/dist"),
    panelAccessMode,
    maxConcurrentRuns: Number(str(env, "QA_MAX_CONCURRENT_RUNS", "1")),
    llm: {
      baseUrl: str(env, "QA_LLM_BASE_URL", ""),
      apiKey: str(env, "QA_LLM_API_KEY", ""),
      model: str(env, "QA_LLM_MODEL", ""),
      proBaseUrl: str(env, "QA_LLM_PRO_BASE_URL", ""),
      proApiKey: str(env, "QA_LLM_PRO_API_KEY", ""),
      proModel: str(env, "QA_LLM_PRO_MODEL", ""),
    },
    llmCustomHostAllowlist: str(env, "QA_LLM_CUSTOM_HOST_ALLOWLIST", "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
    autoDiagnose: bool(env, "QA_AUTO_DIAGNOSE", true),
    webFetch: {
      baseUrl: str(env, "QA_WEB_FETCH_URL", ""),
      token: str(env, "QA_WEB_FETCH_TOKEN", ""),
    },
    agentDryRunTimeoutMs: Number(
      str(env, "QA_AGENT_DRYRUN_TIMEOUT_MS", "120000"),
    ),
  };
}

/** Match the access-mode contract at the socket, before request middleware. */
export function controlListenHost(
  config: Pick<Config, "panelAccessMode" | "listenHost">,
): string {
  return (
    config.listenHost ??
    (config.panelAccessMode === "local" ? "127.0.0.1" : "0.0.0.0")
  );
}

import type {
  AiDiagnoseResponse,
  AiDraftResponse,
  CatalogOverrideRequest,
  CatalogResponse,
  CreateRunResponse,
  CustomScenarioDoc,
  CustomScenarioResponse,
  DraftStep,
  HitlAnswerRequest,
  HitlPendingResponse,
  RunDetailResponse,
  RunDiagnosesResponse,
  RunEventChannel,
  RunEventsResponse,
  RunLogResponse,
  RunsListResponse,
  ScenarioTemplatesResponse,
  ServerLogsResponse,
  StepTemplatesResponse,
  StopRunResponse,
  TrendsResponse,
} from "./types";

/**
 * Базовый URL REST API control-plane.
 *
 * В проде панель раздаётся самим control-plane (same-origin), поэтому
 * дефолт — относительный путь `/api/v1/qa`. В dev-режиме Vite проксирует
 * этот путь на `http://127.0.0.1:8091` (см. vite.config.ts), либо можно
 * явно указать другой control-plane через `VITE_QA_API_URL`.
 */
const API_BASE =
  (import.meta.env.VITE_QA_API_URL as string | undefined) ?? "/api/v1/qa";

/** Same base used by image/video endpoints that return bytes rather than JSON. */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** Пункт списка ошибок валидации (`issues[]`) из ответа control-plane (400). */
export interface ApiIssue {
  path: string;
  message: string;
}

/** Ошибка API с HTTP-статусом — отличаем 404 (модуль не подключён) от прочих. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /** Детализация валидации (POST/PUT /custom-scenarios отдаёт `issues[]`). */
    public readonly issues?: ApiIssue[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Ошибка недоступности control-plane (сеть/DNS/CORS, не HTTP-ответ). */
export class ApiUnavailableError extends Error {
  constructor(message = "control-plane недоступен") {
    super(message);
    this.name = "ApiUnavailableError";
  }
}

/**
 * Универсальная обёртка над fetch к control-plane API.
 *
 * @param path Путь относительно API_BASE (начинается с `/`).
 * @param init Доп. параметры fetch (метод, тело, AbortSignal и т.п.).
 * @returns Распарсенный JSON-ответ.
 * @throws ApiError при не-2xx HTTP-ответе.
 * @throws ApiUnavailableError при сетевой ошибке (сервис недоступен).
 */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...init, headers });
  } catch (err) {
    // AbortError — не реальная недоступность, а отмена запроса (unmount/новый цикл опроса).
    // Пробрасываем как есть, чтобы useFetch мог тихо её проигнорировать.
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiUnavailableError();
  }

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let issues: ApiIssue[] | undefined;
    try {
      const body = (await res.json()) as {
        error?: string;
        issues?: ApiIssue[];
      };
      if (body.error) message = body.error;
      if (Array.isArray(body.issues)) issues = body.issues;
    } catch {
      // тело не JSON — используем дефолтное сообщение
    }
    throw new ApiError(message, res.status, issues);
  }

  return (await res.json()) as T;
}

/** GET /runs — список последних прогонов. */
export function getRuns(
  limit = 30,
  signal?: AbortSignal,
): Promise<RunsListResponse> {
  return apiFetch<RunsListResponse>(`/runs?limit=${limit}`, { signal });
}

/** GET /runs/:seq — деталка одного прогона. */
export function getRun(
  seq: number,
  signal?: AbortSignal,
): Promise<RunDetailResponse> {
  return apiFetch<RunDetailResponse>(`/runs/${seq}`, { signal });
}

/**
 * Состояние браузера прогона, принимаемое `POST /runs` (см. RunBrowserState на
 * бэке, packages/control/src/store/types.ts). Совпадает по форме с
 * `BrowserState` из components/BrowserStateControls.tsx — тип не импортируем
 * оттуда намеренно (api.ts не должен зависеть от components/), держим
 * структурно совместимую копию полей.
 */
export interface RunBrowserStateInput {
  clearCookies?: boolean;
  clearCache?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  /** Формат `"<ширина>x<высота>"`, напр. `"1280x800"`. */
  viewport?: string;
  network?:
    | "offline"
    | "slow-3g"
    | "fast-3g"
    | { downloadKbps: number; uploadKbps: number; latencyMs: number };
  engine?: "chromium" | "firefox" | "webkit";
  channel?: string;
  device?: string;
}

/**
 * POST /runs — поставить прогон в очередь.
 *
 * `suite` теперь опционален: можно запустить НАБОР СЦЕНАРИЕВ через
 * `scenarios` (id из каталога) без suite вовсе. Хотя бы одно из полей
 * (`suite` или `scenarios`) обязано быть задано вызывающим кодом —
 * контроль на бэке.
 */
export function createRun(body: {
  suite?: string;
  env: string;
  /** Exact target chosen in the active project. */
  targetId?: string;
  /** Required for targets classified as live. */
  safetyMode?: "safe" | "confirmed";
  platforms?: string;
  scenarios?: string[];
  actor?: string;
  /**
   * Запустить в режиме наблюдения («живой экран браузера») — control-plane
   * стримит кадры через `GET /runs/:seq/live` (см. liveStreamUrl). Работает
   * для Chromium. Не задано/false — обычный прогон без стрима кадров.
   */
  live?: boolean;
  /**
   * Аккаунт vault, под которым гнать прогон (см. parseAccountKeyForRun) —
   * на бэке это email выбранного аккаунта (VaultAccount.email), не
   * составной accountKey: `env` уже передаётся отдельным полем прогона,
   * дублировать его внутри accountId незачем. Не задано — прогон гостем.
   */
  accountId?: string;
  /** Роль выбранного аккаунта (`user`/`admin`) — см. VaultRole в api/accounts.ts. */
  role?: string;
  /**
   * Имя именованной сессии выбранного аккаунта (менеджер сессий). Не задано/""
   * — основная сессия аккаунта (обратная совместимость). Игнорируется для гостя.
   */
  sessionName?: string;
  /** Состояние браузера (см. RunBrowserStateInput выше). Не задано — дефолт профиля e2e. */
  browserState?: RunBrowserStateInput;
  /**
   * Имя именованного профиля браузера (задача #31, см. api/browserProfiles.ts
   * BrowserProfile.name) — резолвится и мержится с browserState на бэке
   * (профиль — база, явный browserState побеждает поле-в-поле). Не задано —
   * прогон идёт без профиля (прежнее поведение).
   */
  browserProfile?: string;
}): Promise<CreateRunResponse> {
  return apiFetch<CreateRunResponse>("/runs", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Разобранный accountKey — то, что нужно прокинуть в тело createRun. */
export interface ParsedRunAccount {
  /** Email аккаунта — то же значение уходит в поле `accountId` тела createRun. */
  accountId: string;
  /** Роль аккаунта (`user`/`admin`). */
  role: string;
  /** Env, для которого аккаунт сохранён в vault (для сверки с env самого прогона). */
  env: string;
}

/**
 * Разобрать accountKey (см. api/accounts.ts, `env::role::email`) из
 * AccountPicker/useSelectedAccount в поля тела createRun.
 *
 * Пустая строка (выбран «Гость») или нераспознанный ключ — null: аккаунт в
 * createRun не передаём вовсе (прогон идёт без входа, как раньше).
 *
 * @param key accountKey из AccountPicker (value) или useSelectedAccount().
 */
export function parseAccountKeyForRun(key: string): ParsedRunAccount | null {
  const trimmed = key.trim();
  if (trimmed === "") return null;
  const parts = trimmed.split("::");
  if (parts.length !== 3) return null;
  const [env, role, email] = parts as [string, string, string];
  if (env === "" || role === "" || email === "") return null;
  return { accountId: email, role, env };
}

/**
 * GET /runs/:seq/log — полный живой лог шагов прогона (журнал run_events),
 * постраничная выборка «после этого id» по возрастанию.
 *
 * @param seq Номер прогона.
 * @param opts `after` — курсор (id последнего уже полученного события);
 *   `limit` — размер страницы (бэк ограничивает 1..500, дефолт 300);
 *   `onlyErrors` — отдавать только события с ошибкой в payload.
 */
export function getRunLog(
  seq: number,
  opts: { after?: string; limit?: number; onlyErrors?: boolean } = {},
  signal?: AbortSignal,
): Promise<RunLogResponse> {
  const params = new URLSearchParams();
  if (opts.after !== undefined && opts.after !== "")
    params.set("after", opts.after);
  if (opts.limit !== undefined) params.set("limit", String(opts.limit));
  if (opts.onlyErrors === true) params.set("onlyErrors", "1");
  const qs = params.toString();
  return apiFetch<RunLogResponse>(
    `/runs/${seq}/log${qs !== "" ? `?${qs}` : ""}`,
    { signal },
  );
}

/**
 * GET /runs/:seq/events — журнал наблюдаемости прогона с фильтром по каналу
 * (задача #19): `channel=console|network|sse` — события браузера того типа;
 * `channel=step` — журнал шагов теста (test-begin/test-end/step-end, то же
 * самое, что getRunLog, но через единую ручку канала). Пагинация та же, что и
 * у getRunLog («после этого id», курсор `nextAfter`).
 *
 * @param seq Номер прогона.
 * @param channel Канал наблюдаемости.
 * @param opts `after` — курсор; `limit` — размер страницы (бэк ограничивает 1..500, дефолт 300).
 */
export function getRunEvents(
  seq: number,
  channel: RunEventChannel,
  opts: { after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<RunEventsResponse> {
  const params = new URLSearchParams({ channel });
  if (opts.after !== undefined && opts.after !== "")
    params.set("after", opts.after);
  if (opts.limit !== undefined) params.set("limit", String(opts.limit));
  return apiFetch<RunEventsResponse>(
    `/runs/${seq}/events?${params.toString()}`,
    {
      signal,
    },
  );
}

/**
 * GET /logs — серверные логи сервисов платформы из Loki (Grafana
 * datasource-proxy), см. control/src/observability/loki.ts. Окружение может
 * быть не сконфигурировано на бэке (нет `QA_GRAFANA_*` для стенда) — тогда
 * ручка отвечает ApiError(503); вызывающий код должен показать это как
 * «модуль логов не настроен», а не как реальный сбой.
 *
 * @param opts.env Окружение прогона (dev/prod/local — определяет суффикс лейбла на бэке).
 * @param opts.services Имена сервисов платформы БЕЗ суффикса стенда (llm-orchestrator, …).
 * @param opts.minutes Окно «последние N минут» (бэк ограничивает ≤240).
 * @param opts.contains Подстрока-фильтр по тексту строки лога.
 * @param opts.limit Максимум строк НА СЕРВИС (бэк ограничивает ≤500).
 */
export function getServerLogs(
  opts: {
    env: string;
    services: string[];
    minutes?: number;
    contains?: string;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<ServerLogsResponse> {
  const params = new URLSearchParams({
    env: opts.env,
    services: opts.services.join(","),
  });
  if (opts.minutes !== undefined) params.set("minutes", String(opts.minutes));
  if (opts.contains !== undefined && opts.contains !== "")
    params.set("contains", opts.contains);
  if (opts.limit !== undefined) params.set("limit", String(opts.limit));
  return apiFetch<ServerLogsResponse>(`/logs?${params.toString()}`, { signal });
}

/** POST /runs/:seq/stop — остановить прогон. */
export function stopRun(seq: number): Promise<StopRunResponse> {
  return apiFetch<StopRunResponse>(`/runs/${seq}/stop`, { method: "POST" });
}

/** GET /catalog — каталог сценариев (код + overrides). */
export function getCatalog(signal?: AbortSignal): Promise<CatalogResponse> {
  return apiFetch<CatalogResponse>("/catalog", { signal });
}

/** PUT /catalog/:scenarioId/override — правка enabled/quarantined/note. */
export function putCatalogOverride(
  scenarioId: string,
  body: CatalogOverrideRequest,
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/catalog/${encodeURIComponent(scenarioId)}/override`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

/** GET /trends — сводка pass-rate/длительности по сценариям. */
export function getTrends(signal?: AbortSignal): Promise<TrendsResponse> {
  return apiFetch<TrendsResponse>("/trends", { signal });
}

/**
 * GET /hitl/pending — список ожидающих HITL-запросов.
 *
 * Модуль HITL может быть ещё не подключён (или ещё не задеплоен) —
 * вызывающий код (раздел HITL) трактует ApiError(404) как «модуль ещё
 * не подключён», а не как ошибку.
 */
export function getHitlPending(
  signal?: AbortSignal,
): Promise<HitlPendingResponse> {
  return apiFetch<HitlPendingResponse>("/hitl/pending", { signal });
}

/** POST /hitl/:id/answer — ответить на HITL-запрос. */
export function postHitlAnswer(
  id: string,
  body: HitlAnswerRequest,
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/hitl/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * Ссылка на HTML-отчёт Playwright для прогона.
 *
 * Роут `/artifacts` смонтирован в control-plane отдельно от `/api/v1/qa`
 * (на корне), поэтому строим путь от корня текущего origin, а не от
 * API_BASE — в dev Vite проксирует `/artifacts` так же, как `/api`.
 */
export function htmlReportUrl(seq: number): string {
  return `/artifacts/run-${seq}/html-report/index.html`;
}

/** Ссылка на корень каталога артефактов прогона (трейсы, видео, json). */
export function artifactsRootUrl(seq: number): string {
  return `/artifacts/run-${seq}/`;
}

/**
 * Ссылка на конкретный артефакт теста (video/screenshot/trace) по его `path`.
 *
 * `path` уже релятивен к корню артефактов (control-plane релятивизирует его к
 * artifactsDir — см. docs/ARCHITECTURE.md, «Медиа в результатах»), поэтому строим
 * от корня origin, как htmlReportUrl/artifactsRootUrl (в dev Vite проксирует
 * `/artifacts`). В local-режиме доступ ограничен loopback, в proxy-режиме
 * авторизацию server-side выполняет gateway; секрет в URL не попадает.
 *
 * @param path Путь артефакта из RunTestAttachment.path.
 * @returns URL для `href`/`src`.
 */
export function artifactUrl(path: string): string {
  const clean = path.replace(/^\/+/, "");
  const base = `/artifacts/${clean}`;
  return base;
}

/**
 * Ссылка на SSE-поток кадров живого экрана браузера (`GET /runs/:seq/live`).
 *
 * Открывается через `EventSource` (см. RunDetailSection) — события `frame`
 * (JSON `{frameNo, ts, dataBase64}`, base64 JPEG) и `end` (поток закрыт,
 * тест завершился). Авторизация соответствует artifactUrl и не требует
 * браузерного service-token.
 *
 * @param seq Номер прогона.
 * @returns URL для `new EventSource(...)`.
 */
export function liveStreamUrl(seq: number): string {
  const base = `${API_BASE}/runs/${seq}/live`;
  return base;
}

// ── Кастомные сценарии и LLM-ассистент (Фаза 5) ──────────────────────────────

/** GET /ai/step-templates — белый список шаблонов шагов (без LLM). */
export function getStepTemplates(
  signal?: AbortSignal,
): Promise<StepTemplatesResponse> {
  return apiFetch<StepTemplatesResponse>("/ai/step-templates", { signal });
}

/**
 * POST /ai/draft — собрать черновик шагов из русского описания теста.
 *
 * @throws ApiError(422) с текстом причины, если LLM не смогла собрать валидный
 *   набор шагов; ApiError(503) — если LLM не сконфигурирована.
 */
export function aiDraft(description: string): Promise<AiDraftResponse> {
  return apiFetch<AiDraftResponse>("/ai/draft", {
    method: "POST",
    body: JSON.stringify({ description }),
  });
}

export interface AiAgentSessionResponse {
  session: {
    sessionId: string;
    status:
      | "running"
      | "approval_required"
      | "paused"
      | "manual"
      | "done"
      | "stopped"
      | "error";
    pendingRequest?: {
      kind: "approval" | "message";
      requestId: string;
      summary?: string;
      question?: string;
      action?: string;
      risk?: string;
    };
    steps?: DraftStep[];
    partialSteps?: DraftStep[];
    summary?: string;
    detail?: string;
    errorMessage?: string;
    fixtureMode?: "auto" | "ask";
    generatedAssets?: AiAgentGeneratedAsset[];
  };
}

/** Safe metadata of a file generated by the agent. Never includes its bytes or code. */
export interface AiAgentGeneratedAsset {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  source: "generated";
  lifecycle: "library" | "temporary";
  expiresAt?: string;
}

/** Запускает браузерный tool-loop: сначала реальная страница, затем dry-run. */
export function startAiAgent(body: {
  description: string;
  env: string;
  targetId: string;
  safetyMode: "safe" | "confirmed";
  /** Explicit project-library assets that the browser agent may attach. */
  assetIds?: string[];
  accountId?: string;
  accountRole?: "user" | "admin";
  sessionName?: string;
  /** Whether this particular test asks before the sandbox creates a new file. */
  fixtureMode?: "auto" | "ask";
}): Promise<{ sessionId: string }> {
  return apiFetch<{ sessionId: string }>("/ai/agent", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function respondAiAgent(
  sessionId: string,
  body: { requestId: string; approved?: boolean; message?: string },
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/ai/agent/${encodeURIComponent(sessionId)}/respond`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function getAiAgent(sessionId: string): Promise<AiAgentSessionResponse> {
  return apiFetch<AiAgentSessionResponse>(
    `/ai/agent/${encodeURIComponent(sessionId)}`,
  );
}

export function agentLiveStreamUrl(sessionId: string): string {
  return `${API_BASE}/ai/agent/${encodeURIComponent(sessionId)}/live`;
}

type AiAgentLifecycleStatus = "running" | "paused" | "manual" | "stopped";

function agentLifecycle(
  sessionId: string,
  action: "pause" | "resume" | "takeover" | "stop",
): Promise<{ ok: true; status: AiAgentLifecycleStatus }> {
  return apiFetch<{ ok: true; status: AiAgentLifecycleStatus }>(
    `/ai/agent/${encodeURIComponent(sessionId)}/${action}`,
    { method: "POST" },
  );
}

export const pauseAiAgent = (sessionId: string) =>
  agentLifecycle(sessionId, "pause");
export const resumeAiAgent = (sessionId: string) =>
  agentLifecycle(sessionId, "resume");
export const takeoverAiAgent = (sessionId: string) =>
  agentLifecycle(sessionId, "takeover");
export const stopAiAgent = (sessionId: string) =>
  agentLifecycle(sessionId, "stop");

export type AiAgentInputCommand =
  | {
      type: "mouse";
      action: "click" | "move" | "down" | "up";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
    }
  | { type: "key"; key?: string; text?: string }
  | { type: "scroll"; x: number; y: number; deltaY: number; deltaX?: number };

export function sendAiAgentInput(
  sessionId: string,
  command: AiAgentInputCommand,
): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>(
    `/ai/agent/${encodeURIComponent(sessionId)}/input`,
    {
      method: "POST",
      body: JSON.stringify(command),
    },
  );
}

export interface AiAgentEvent {
  seq: number;
  ts: string;
  type: string;
  payload: Record<string, unknown>;
}

export function getAiAgentEvents(
  sessionId: string,
  after = 0,
): Promise<{
  events: AiAgentEvent[];
  nextAfter: number;
  hasMore: boolean;
}> {
  return apiFetch<{
    events: AiAgentEvent[];
    nextAfter: number;
    hasMore: boolean;
  }>(
    `/ai/agent/${encodeURIComponent(sessionId)}/events?after=${after}&limit=100`,
  );
}

/**
 * POST /ai/draft (режим правки) — попросить ИИ ИЗМЕНИТЬ текущие шаги по
 * инструкции («добавь проверку X», «убери шаг 3», «поменяй модель на Pro»).
 * Возвращает обновлённый ПОЛНЫЙ набор шагов.
 *
 * @throws ApiError(422) если ИИ не смог применить правку; ApiError(503) — LLM
 *   не сконфигурирована.
 */
export function aiEditDraft(
  currentSteps: DraftStep[],
  instruction: string,
): Promise<AiDraftResponse> {
  return apiFetch<AiDraftResponse>("/ai/draft", {
    method: "POST",
    body: JSON.stringify({ currentSteps, instruction }),
  });
}

/** GET /scenario-templates — галерея готовых тест-заготовок. */
export function getScenarioTemplates(
  signal?: AbortSignal,
): Promise<ScenarioTemplatesResponse> {
  return apiFetch<ScenarioTemplatesResponse>("/scenario-templates", { signal });
}

/**
 * POST /scenario-templates/take — «взять заготовку как свой»: создаёт
 * редактируемую custom-копию сценария из галереи по её id.
 */
export function takeScenarioTemplate(
  id: string,
): Promise<CustomScenarioResponse> {
  return apiFetch<CustomScenarioResponse>("/scenario-templates/take", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
}

/** GET /custom-scenarios — активные кастомные сценарии (без архивных). */
export function getCustomScenarios(
  signal?: AbortSignal,
): Promise<{ scenarios: CustomScenarioDoc[] }> {
  return apiFetch<{ scenarios: CustomScenarioDoc[] }>("/custom-scenarios", {
    signal,
  });
}

/** GET /custom-scenarios/:id — один кастомный сценарий (для предзаполнения редактора). */
export function getCustomScenario(
  id: string,
  signal?: AbortSignal,
): Promise<CustomScenarioResponse> {
  return apiFetch<CustomScenarioResponse>(
    `/custom-scenarios/${encodeURIComponent(id)}`,
    { signal },
  );
}

/**
 * POST /custom-scenarios — создать кастомный сценарий.
 *
 * @throws ApiError(400) с сообщением; тело может содержать `issues[]` —
 *   вызывающий код парсит их через parseIssues (см. api.ts).
 */
export function createCustomScenario(body: {
  title: string;
  description?: string;
  steps: DraftStep[];
}): Promise<CustomScenarioResponse> {
  return apiFetch<CustomScenarioResponse>("/custom-scenarios", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /custom-scenarios/:id — обновить кастомный сценарий (бампит version). */
export function updateCustomScenario(
  id: string,
  body: { title: string; description?: string; steps: DraftStep[] },
): Promise<CustomScenarioResponse> {
  return apiFetch<CustomScenarioResponse>(
    `/custom-scenarios/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /custom-scenarios/:id — архивировать (мягкое удаление). */
export function deleteCustomScenario(
  id: string,
): Promise<{ ok: boolean; archived: boolean }> {
  return apiFetch<{ ok: boolean; archived: boolean }>(
    `/custom-scenarios/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * POST /custom-scenarios/:id/copy — скопировать кастомный тест в ДРУГОЙ
 * проект (задача #33/copy-to-project, «поделиться без общего пула»). Копия
 * заводится под НОВЫМ id (версия сбрасывается на 1, история версий исходника
 * не переносится) — см. control/src/http/api.ts. Работает только для custom.*
 * сценариев (встроенные код-сценарии сначала копируются «как свой» через
 * copyBuiltinScenario, потом уже этой ручкой).
 *
 * @throws ApiError(400) — невалидный/отсутствующий toProjectId; ApiError(404) —
 *   сценарий-источник или целевой проект не найдены.
 */
export function copyTestToProject(
  scenarioId: string,
  toProjectId: string,
): Promise<CustomScenarioResponse> {
  return apiFetch<CustomScenarioResponse>(
    `/custom-scenarios/${encodeURIComponent(scenarioId)}/copy`,
    { method: "POST", body: JSON.stringify({ toProjectId }) },
  );
}

/**
 * POST /ai/diagnose — LLM-диагноз падения теста по-русски.
 *
 * Обычно панель уже читает готовый диагноз из bulk-ответа `GET /runs/:seq/diagnoses`
 * (авто-сгенерённый control-plane на упавшем прогоне) — эта ручка нужна для
 * незакэшированных случаев (авто-триггер не успел/выключен) и для «Пере-диагностировать»
 * (`opts.force`).
 *
 * @param runSeq Номер прогона.
 * @param testId Стабильный ключ теста (scenarioId ?? `title::project` — см. testKey в format.ts).
 * @param opts.pro Считать более дорогой/точной моделью (`pro`) вместо дефолтной.
 * @param opts.force Перезаписать уже закэшированный диагноз (`?force=1`), а не просто отдать кэш.
 * @throws ApiError(503) — LLM не сконфигурирована; ApiError(422) — LLM-ошибка.
 */
export function aiDiagnose(
  runSeq: number,
  testId: string,
  opts: { pro?: boolean; force?: boolean } = {},
): Promise<AiDiagnoseResponse> {
  const qs = opts.force === true ? "?force=1" : "";
  return apiFetch<AiDiagnoseResponse>(`/ai/diagnose${qs}`, {
    method: "POST",
    body: JSON.stringify({
      runSeq,
      testId,
      ...(opts.pro === true ? { pro: true } : {}),
    }),
  });
}

/**
 * GET /runs/:seq/diagnoses — bulk уже посчитанных диагнозов прогона (кэш
 * qa_db.ai_diagnoses, ключ по testId). Панель тянет это один раз на деталке
 * прогона вместо N точечных `POST /ai/diagnose` по каждому упавшему тесту —
 * авто-диагноз control-plane уже посчитал их все на падении прогона.
 *
 * @param seq Номер прогона.
 */
export function getRunDiagnoses(
  seq: number,
  signal?: AbortSignal,
): Promise<RunDiagnosesResponse> {
  return apiFetch<RunDiagnosesResponse>(`/runs/${seq}/diagnoses`, { signal });
}

// ── Живой экран: обратный канал ввода (take-control) ─────────────────────────

/**
 * Команда ввода для take-control (режим «Взять управление» живого экрана).
 * Координаты `x`/`y` — НОРМАЛИЗОВАННЫЕ 0..1 относительно кадра (панель считает
 * их от реального размера `<img>`, раннер умножает на размеры вьюпорта).
 */
export type LiveInputCommand =
  | {
      type: "mouse";
      action: "click" | "move" | "down" | "up";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
    }
  | { type: "key"; key?: string; text?: string }
  | { type: "scroll"; x: number; y: number; deltaY: number; deltaX?: number };

/**
 * POST /runs/:seq/input — отправить одну команду ввода в живой прогон
 * (take-control). Fire-and-forget по смыслу: панель дёргает эту функцию по
 * клику/движению/клавише/скроллу, поэтому вызывающий код глушит ошибки на
 * месте (транзиентная сеть не должна ломать UX наблюдения).
 *
 * @param seq Номер прогона.
 * @param cmd Команда ввода (нормализованные координаты).
 * @returns `{ ok }` — `ok:false`, если live-сессии нет (управление недоступно).
 */
export function sendLiveInput(
  seq: number,
  cmd: LiveInputCommand,
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/runs/${seq}/input`, {
    method: "POST",
    body: JSON.stringify(cmd),
  });
}

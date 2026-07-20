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
  RunsListResponse,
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

/**
 * Внутренний секрет для заголовка `X-Internal-Secret`.
 *
 * В dev задаётся через `VITE_QA_API_SECRET`. В проде same-origin запросы
 * идут через прокси control-plane, который сам подставляет секрет —
 * панели он не нужен (пусто).
 */
const API_SECRET =
  (import.meta.env.VITE_QA_API_SECRET as string | undefined) ?? "";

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
async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (API_SECRET !== "") {
    headers.set("X-Internal-Secret", API_SECRET);
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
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
  platforms?: string;
  scenarios?: string[];
  actor?: string;
  /**
   * Запустить в режиме наблюдения («живой экран браузера») — control-plane
   * стримит кадры через `GET /runs/:seq/live` (см. liveStreamUrl). Работает
   * для Chromium. Не задано/false — обычный прогон без стрима кадров.
   */
  live?: boolean;
}): Promise<CreateRunResponse> {
  return apiFetch<CreateRunResponse>("/runs", {
    method: "POST",
    body: JSON.stringify(body),
  });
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
 * `/artifacts`). Если задан внутренний секрет — прокидываем его query-параметром
 * `?token=` (браузерная навигация/`<video>`/`<img>` не умеют слать заголовки;
 * см. internalAuth control-plane). В проде секрет пуст — same-origin без токена.
 *
 * @param path Путь артефакта из RunTestAttachment.path.
 * @returns URL для `href`/`src`.
 */
export function artifactUrl(path: string): string {
  const clean = path.replace(/^\/+/, "");
  const base = `/artifacts/${clean}`;
  return API_SECRET !== ""
    ? `${base}?token=${encodeURIComponent(API_SECRET)}`
    : base;
}

/**
 * Ссылка на SSE-поток кадров живого экрана браузера (`GET /runs/:seq/live`).
 *
 * Открывается через `EventSource` (см. RunDetailSection) — события `frame`
 * (JSON `{frameNo, ts, dataBase64}`, base64 JPEG) и `end` (поток закрыт,
 * тест завершился). `EventSource` не умеет слать заголовки, поэтому секрет —
 * тем же приёмом, что и artifactUrl: query-параметром `?token=`. В проде
 * секрет пуст — same-origin без токена.
 *
 * @param seq Номер прогона.
 * @returns URL для `new EventSource(...)`.
 */
export function liveStreamUrl(seq: number): string {
  const base = `${API_BASE}/runs/${seq}/live`;
  return API_SECRET !== ""
    ? `${base}?token=${encodeURIComponent(API_SECRET)}`
    : base;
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
 * POST /ai/diagnose — LLM-диагноз падения теста по-русски.
 *
 * @param runSeq Номер прогона.
 * @param testId Стабильный ключ теста (scenarioId ?? `title::project` — см. testKey в format.ts).
 * @throws ApiError(503) — LLM не сконфигурирована; ApiError(422) — LLM-ошибка.
 */
export function aiDiagnose(
  runSeq: number,
  testId: string,
): Promise<AiDiagnoseResponse> {
  return apiFetch<AiDiagnoseResponse>("/ai/diagnose", {
    method: "POST",
    body: JSON.stringify({ runSeq, testId }),
  });
}

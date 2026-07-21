import { ApiError, apiFetch } from "../api";

/**
 * API-модуль раздела «Аналитика»: дифф прогонов, golden-эталон, флаки-радар,
 * известные проблемы (known issues).
 *
 * ВНИМАНИЕ: часть эндпоинтов уже есть в control-plane (diff/golden/flaky/
 * known-issues), но новые могут отвечать 404/501, пока бэкенд-агент их не
 * дорастит. Вызывающий код трактует 404/501 как «модуль ещё не готов».
 */

/**
 * Ссылка на тест внутри диффа (newlyFailed/fixed/stillFailing/flakyCandidates).
 * Точная форма ещё уточняется бэком, поэтому известные поля опциональны, а
 * остальное ловим индексной сигнатурой — UI не должен падать на расхождении.
 */
export interface DiffTestRef {
  testId?: string;
  scenarioId?: string | null;
  title?: string;
  project?: string;
  status?: string;
  durationMs?: number;
  [key: string]: unknown;
}

/** Детализация диффа: регресс/фиксы/стабильные падения/кандидаты во флаки. */
export interface DiffDetail {
  newlyFailed: DiffTestRef[];
  fixed: DiffTestRef[];
  stillFailing: DiffTestRef[];
  flakyCandidates: DiffTestRef[];
  /** Агрегированные счётчики, если бэк отдаёт их отдельно от массивов. */
  summary?: Record<string, number>;
}

/** Сводка диффа прогона против базы (ответ GET /runs/:seq/diff). */
export interface DiffResponse {
  run: { seq: number; suite?: string; env: string; status: string };
  baseline: { seq: number; suite?: string; env: string; status: string } | null;
  diff: DiffDetail;
}

/** Одна строка флаки-радара (ответ GET /flaky). */
export interface FlakyRow {
  testId: string;
  title?: string;
  scenarioId?: string | null;
  project?: string;
  /** Сколько раз тест появлялся в окне прогонов. */
  appearances?: number;
  /** Сколько раз падал в окне. */
  failures?: number;
  flips: number;
  score: number;
  lastStatus?: string;
}

/** Ответ GET /flaky. */
export interface FlakyResponse {
  window: number;
  env: string | null;
  runsUsed: number;
  flaky: FlakyRow[];
}

/** Известная проблема теста (ответ GET /known-issues). */
export interface KnownIssue {
  _id: string;
  testId: string;
  reason: string;
  link?: string;
  createdAt: string;
  active: boolean;
}

/**
 * GET /runs/:seq/diff — дифф прогона против базы.
 *
 * @param seq     Номер прогона.
 * @param against `"prev"` | `"golden"` | номер прогона (по умолчанию `"prev"`).
 */
export function getDiff(
  seq: number,
  against?: string,
  signal?: AbortSignal,
): Promise<DiffResponse> {
  const qs = against ? `?against=${encodeURIComponent(against)}` : "";
  return apiFetch<DiffResponse>(`/runs/${seq}/diff${qs}`, { signal });
}

/** POST /runs/:seq/golden — назначить/снять эталон (golden) на suite+env. */
export function setGolden(
  seq: number,
  golden: boolean,
): Promise<{ ok: boolean; seq: number; golden: boolean }> {
  return apiFetch<{ ok: boolean; seq: number; golden: boolean }>(
    `/runs/${seq}/golden`,
    { method: "POST", body: JSON.stringify({ golden }) },
  );
}

/** GET /flaky — флаки-радар (нестабильные тесты по окну прогонов). */
export function getFlaky(
  params?: { window?: number; env?: string; limit?: number },
  signal?: AbortSignal,
): Promise<FlakyResponse> {
  const qs = new URLSearchParams();
  if (params?.window !== undefined) qs.set("window", String(params.window));
  if (params?.env !== undefined) qs.set("env", params.env);
  if (params?.limit !== undefined) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<FlakyResponse>(`/flaky${suffix}`, { signal });
}

/** GET /known-issues — известные проблемы (по умолчанию — все; ?active=true — активные). */
export function listKnownIssues(
  activeOnly?: boolean,
  signal?: AbortSignal,
): Promise<{ issues: KnownIssue[] }> {
  const qs = activeOnly ? "?active=true" : "";
  return apiFetch<{ issues: KnownIssue[] }>(`/known-issues${qs}`, { signal });
}

/** POST /known-issues — завести известную проблему на тест. */
export function createKnownIssue(body: {
  testId: string;
  reason: string;
  link?: string;
}): Promise<{ issue: KnownIssue }> {
  return apiFetch<{ issue: KnownIssue }>("/known-issues", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** DELETE /known-issues/:id — логически снять известную проблему (active:false). */
export function deleteKnownIssue(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/known-issues/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Проверить, что ошибка означает «этот виджет аналитики ещё не подключён на
 * бэкенде» (404/501), а не реальный сбой control-plane. Все панели раздела
 * трактуют такую ошибку мягко (нейтральная подсказка), а не красным баннером.
 */
export function isModuleNotReady(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 404 || error.status === 501)
  );
}

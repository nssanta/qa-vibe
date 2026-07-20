/**
 * Классификация статуса теста в одну из трёх укрупнённых категорий.
 *
 * Реальные данные раннера (JSON-репортер Playwright) используют более
 * широкий набор значений ("expected"/"unexpected" и т.п.), чем
 * задокументированный в контракте enum ("passed"/"failed"/...) —
 * см. предупреждение в types.ts. Эта функция — единая точка классификации,
 * переиспользуемая везде (фильтры деталки прогона, спарклайны трендов),
 * чтобы не размазывать список статусов по компонентам.
 */
export type StatusKind = "pass" | "fail" | "skip";

const FAILED_STATUSES = new Set([
  "failed",
  "unexpected",
  "timedOut",
  "interrupted",
]);
const SKIPPED_STATUSES = new Set(["skipped"]);
/** Flaky — тест упал хотя бы раз перед успехом; трактуем как проблему, не как чистый pass. */
const FLAKY_STATUSES = new Set(["flaky"]);

/** Классифицировать строку статуса в pass/fail/skip. */
export function classifyStatus(status: string): StatusKind {
  if (FAILED_STATUSES.has(status)) return "fail";
  if (SKIPPED_STATUSES.has(status)) return "skip";
  if (FLAKY_STATUSES.has(status)) return "fail";
  return "pass";
}

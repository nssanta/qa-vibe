import type { RunTestResult } from "../store/types.js";

/**
 * Стабильный ключ теста для сравнения между прогонами.
 *
 * Используется `scenarioId` из каталога, если он проставлен (аннотация
 * `scenario-id` в раннере — см. `parseResults` в runner.ts); иначе — пара
 * `title::project`, стабильная для ручных/незакаталоженных спеков.
 *
 * @param t Результат теста (или его часть — title/project/scenarioId).
 * @returns Стабильный идентификатор теста.
 */
export function testKey(
  t: Pick<RunTestResult, "scenarioId" | "title" | "project">,
): string {
  return t.scenarioId ?? `${t.title}::${t.project}`;
}

/**
 * Считает статус теста "падением" для целей аналитики (дифф/флаки-радар).
 *
 * `failed`, `timedOut` и `interrupted` — падение; `passed`/`flaky`/`skipped` —
 * нет (flaky в итоге прошёл на ретрае, skipped не даёт сигнала прошёл/упал).
 *
 * @param status Статус результата теста.
 * @returns true, если статус считается падением.
 */
export function isFailingStatus(status: RunTestResult["status"]): boolean {
  return (
    status === "failed" || status === "timedOut" || status === "interrupted"
  );
}

import type { RunTestResult } from "../store/types.js";
import { isFailingStatus, testKey } from "./key.js";

/** Краткое описание теста в списках диффа. */
export interface DiffTestEntry {
  testId: string;
  title: string;
  project: string;
}

/** Результат сравнения результатов двух прогонов по testId. */
export interface DiffResult {
  /** Было passed/не было вовсе → стало failed. */
  newlyFailed: DiffTestEntry[];
  /** Было failed → стало passed. */
  fixed: DiffTestEntry[];
  /** Было failed → всё ещё failed. */
  stillFailing: DiffTestEntry[];
  /** upstream-статус `flaky` в текущем прогоне (упал, но прошёл на ретрае). */
  flakyCandidates: DiffTestEntry[];
  summary: {
    newlyFailed: number;
    fixed: number;
    stillFailing: number;
    flakyCandidates: number;
  };
}

/** Приводит результат теста к компактной записи списка диффа. */
function toEntry(t: RunTestResult): DiffTestEntry {
  return { testId: testKey(t), title: t.title, project: t.project };
}

/**
 * Сравнивает результаты двух прогонов по стабильному testId
 * (`scenarioId` либо `title::project`).
 *
 * Тесты, отсутствующие в базовом прогоне (сценарий новый или каталог
 * поменялся) не имеют статуса "до" — если такой тест сейчас упал, он всё
 * равно попадает в `newlyFailed` (для наблюдателя это тоже «стало хуже»,
 * сравнивать не с чем, но регрессия налицо). Тесты, пропавшие из ТЕКУЩЕГО
 * прогона (были в baseline, исчезли из каталога), просто не встречаются в
 * выдаче — они не наблюдаемы сейчас, это не ошибка функции.
 *
 * @param current  perTest прогона, который анализируем (GET .../diff).
 * @param baseline perTest прогона для сравнения (prev/golden/явный seq),
 *                 либо `[]`, если сравнивать не с чем (первый прогон suite+env).
 * @returns Списки newlyFailed/fixed/stillFailing/flakyCandidates + сводка.
 */
export function diffRuns(
  current: RunTestResult[],
  baseline: RunTestResult[],
): DiffResult {
  const baselineByKey = new Map(baseline.map((t) => [testKey(t), t]));

  const newlyFailed: DiffTestEntry[] = [];
  const fixed: DiffTestEntry[] = [];
  const stillFailing: DiffTestEntry[] = [];
  const flakyCandidates: DiffTestEntry[] = [];

  for (const cur of current) {
    if (cur.status === "flaky") flakyCandidates.push(toEntry(cur));

    const base = baselineByKey.get(testKey(cur));
    const isFailingNow = isFailingStatus(cur.status);

    if (!base) {
      if (isFailingNow) newlyFailed.push(toEntry(cur));
      continue;
    }

    const wasFailing = isFailingStatus(base.status);
    if (!wasFailing && isFailingNow) newlyFailed.push(toEntry(cur));
    else if (wasFailing && !isFailingNow) fixed.push(toEntry(cur));
    else if (wasFailing && isFailingNow) stillFailing.push(toEntry(cur));
  }

  return {
    newlyFailed,
    fixed,
    stillFailing,
    flakyCandidates,
    summary: {
      newlyFailed: newlyFailed.length,
      fixed: fixed.length,
      stillFailing: stillFailing.length,
      flakyCandidates: flakyCandidates.length,
    },
  };
}

import type { RunTestResult } from "../store/types.js";
import { isFailingStatus, testKey } from "./key.js";

/** Флаки-метрики одного теста за окно прогонов. */
export interface FlakyStat {
  testId: string;
  title: string;
  project: string;
  /** Сколько прогонов из окна вообще содержат этот тест (в т.ч. skipped). */
  appearances: number;
  /** Сколько из них — с падающим статусом (failed/timedOut/interrupted). */
  failures: number;
  /** Число переворотов passed↔failed между соседними появлениями теста. */
  flips: number;
  /** flips / (appearances - 1); 0, если тест встретился 0 или 1 раз. */
  score: number;
  /** Статус в самом позднем прогоне окна, где тест присутствовал. */
  lastStatus: RunTestResult["status"];
}

/** Накопитель по одному тесту в ходе обхода окна прогонов. */
interface Acc {
  title: string;
  project: string;
  appearances: number;
  failures: number;
  flips: number;
  lastStatus: RunTestResult["status"];
  /** isFailingStatus последнего НЕ skipped появления (null — ещё не было). */
  lastSignal: boolean | null;
}

/**
 * Считает флаки-метрики по истории прогонов (радар нестабильных тестов).
 *
 * `skipped` не несёт сигнала «прошёл/упал»: такое появление учитывается в
 * `appearances`, но не участвует в поиске соседних для подсчёта `flips`
 * (сосед ищется по ближайшему предыдущему НЕ skipped появлению).
 *
 * @param runsPerTest perTest окна прогонов в ХРОНОЛОГИЧЕСКОМ порядке
 *                     (от старого к новому — важно для корректных flips).
 * @returns Статистика по каждому встреченному тесту (без сортировки —
 *          сортировку/топ-N делает вызывающий код маршрута).
 */
export function computeFlaky(runsPerTest: RunTestResult[][]): FlakyStat[] {
  const acc = new Map<string, Acc>();

  for (const perTest of runsPerTest) {
    for (const t of perTest) {
      const key = testKey(t);
      const cur = acc.get(key) ?? {
        title: t.title,
        project: t.project,
        appearances: 0,
        failures: 0,
        flips: 0,
        lastStatus: t.status,
        lastSignal: null,
      };
      cur.appearances += 1;
      cur.lastStatus = t.status;
      if (isFailingStatus(t.status)) cur.failures += 1;
      if (t.status !== "skipped") {
        const signal = isFailingStatus(t.status);
        if (cur.lastSignal !== null && cur.lastSignal !== signal) {
          cur.flips += 1;
        }
        cur.lastSignal = signal;
      }
      acc.set(key, cur);
    }
  }

  return [...acc.entries()].map(([testId, a]) => ({
    testId,
    title: a.title,
    project: a.project,
    appearances: a.appearances,
    failures: a.failures,
    flips: a.flips,
    score: a.appearances > 1 ? a.flips / (a.appearances - 1) : 0,
    lastStatus: a.lastStatus,
  }));
}

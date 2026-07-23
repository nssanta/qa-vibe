/**
 * Чистые статистические функции для нагрузочного раннера (см. runner.ts).
 *
 * Никакой сети/времени/побочных эффектов — только числа на входе и выходе,
 * поэтому модуль легко покрывается юнит-тестами на известных массивах.
 */

/** Сводка латентности: перцентили + min/max/mean (все значения в мс). */
export interface LatencySummary {
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  mean: number;
}

/**
 * Возвращает значение перцентиля `p` (0..100) из ОТСОРТИРОВАННОГО по
 * возрастанию массива чисел. Метод — nearest-rank (ближайший ранг): индекс
 * округляется вверх, поэтому `p=100` корректно указывает на последний элемент,
 * а `p=0` — на первый.
 *
 * @param sortedArr - массив чисел, ОТСОРТИРОВАННЫЙ по возрастанию (не проверяется).
 * @param p - перцентиль, число 0..100.
 * @returns Значение перцентиля; 0, если массив пуст.
 */
export function percentile(sortedArr: readonly number[], p: number): number {
  if (sortedArr.length === 0) return 0;
  if (p <= 0) return sortedArr[0]!;
  if (p >= 100) return sortedArr[sortedArr.length - 1]!;
  const rank = Math.ceil((p / 100) * sortedArr.length);
  const index = Math.min(Math.max(rank - 1, 0), sortedArr.length - 1);
  return sortedArr[index]!;
}

/**
 * Считает сводную статистику по массиву латентностей (мс): p50/p90/p95/p99 +
 * min/max/mean. Сортирует КОПИЮ массива (вход не мутируется).
 *
 * @param latencies - латентности в миллисекундах, в любом порядке.
 * @returns Сводка `LatencySummary`; на пустом массиве — все поля равны 0.
 */
export function summarize(latencies: readonly number[]): LatencySummary {
  if (latencies.length === 0) {
    return { p50: 0, p90: 0, p95: 0, p99: 0, min: 0, max: 0, mean: 0 };
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
    mean: sum / sorted.length,
  };
}

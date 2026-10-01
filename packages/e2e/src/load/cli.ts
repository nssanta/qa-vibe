/**
 * Точка входа HTTP-нагрузочного раннера: `npm run load --workspace @qa/e2e`.
 *
 * Читает конфиг из env (см. `config.ts`, включая ВСЕ предохранители — обязательный
 * `QA_LOAD_URL`, прод-guard, cap конкурентности), гоняет нагрузку (см. `runner.ts`)
 * и печатает читаемый отчёт на русском в stdout. Код возврата процесса:
 *  - 1, если сам конфиг/прогон не удался (например, сработал прод-guard);
 *  - 1, если задан `QA_LOAD_MAX_ERROR_RATE` и фактический error rate его превысил;
 *  - 0 иначе (порог не задан — прогон считается успешным вне зависимости от error rate).
 *
 * Подхватывает `packages/e2e/.env` (как и остальной e2e-тулинг), чтобы
 * `QA_LOAD_*` можно было держать в обычном `.env`, а не только в shell-окружении.
 */

import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { readLoadConfig } from "./config";
import { runLoad, type LoadResult } from "./runner";

// packages/e2e/.env — на два уровня выше (src/load/cli.ts → src/load → src → e2e root).
// Не переопределяет уже выставленные переменные окружения; если файла нет — не падает.
const e2eRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.env.QA_LOAD_ENV !== "0")
  loadEnv({ path: resolve(e2eRoot, ".env") });

/**
 * Форматирует результат прогона в читаемый отчёт (RU-подписи) для stdout.
 *
 * @param result - структурированный результат `runLoad`.
 * @returns Многострочный текст отчёта.
 */
export function formatReport(result: LoadResult): string {
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  const ms = (n: number) => `${n.toFixed(1)} мс`;
  return [
    "── Нагрузочный тест: отчёт ──────────────────────────────",
    `Запросов всего:          ${result.totalRequests}`,
    `Успешно (2xx/3xx):       ${result.okCount}`,
    `HTTP-ошибки (4xx/5xx):   ${result.httpErrorCount}`,
    `Сетевые ошибки/таймауты: ${result.networkErrorCount}`,
    `Доля ошибок:             ${pct(result.errorRate)}`,
    `Длительность фазы:       ${(result.durationMs / 1000).toFixed(2)} с`,
    `RPS (пропускная способность): ${result.rps.toFixed(2)}`,
    "Латентность:",
    `  min:  ${ms(result.latency.min)}`,
    `  p50:  ${ms(result.latency.p50)}`,
    `  p90:  ${ms(result.latency.p90)}`,
    `  p95:  ${ms(result.latency.p95)}`,
    `  p99:  ${ms(result.latency.p99)}`,
    `  max:  ${ms(result.latency.max)}`,
    `  mean: ${ms(result.latency.mean)}`,
    "──────────────────────────────────────────────────────────",
  ].join("\n");
}

/**
 * Точка входа CLI: читает конфиг, гоняет нагрузку, печатает конфиг+отчёт.
 *
 * @returns Код возврата процесса (0 — ок, 1 — превышен порог `QA_LOAD_MAX_ERROR_RATE`).
 */
async function main(): Promise<number> {
  const config = readLoadConfig();

  const phase =
    config.iterations !== undefined
      ? `iterations=${config.iterations}`
      : `duration=${config.durationSec}s`;
  // eslint-disable-next-line no-console
  console.log(
    `Нагрузочный тест: ${config.method} ${config.url} ` +
      `(concurrency=${config.concurrency}, ${phase}, ` +
      `warmup=${config.warmup}, timeout=${config.timeoutMs}мс)`,
  );

  const result = await runLoad(config);
  // eslint-disable-next-line no-console
  console.log(formatReport(result));

  if (
    config.maxErrorRate !== undefined &&
    result.errorRate > config.maxErrorRate
  ) {
    // eslint-disable-next-line no-console
    console.error(
      `ПОРОГ ПРЕВЫШЕН: errorRate=${(result.errorRate * 100).toFixed(2)}% > ` +
        `QA_LOAD_MAX_ERROR_RATE=${(config.maxErrorRate * 100).toFixed(2)}%`,
    );
    return 1;
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(
      "load/cli: прогон завершился с ошибкой:",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });

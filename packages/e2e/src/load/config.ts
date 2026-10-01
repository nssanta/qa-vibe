/**
 * Конфиг и предохранители HTTP-нагрузочного раннера (задача #34).
 *
 * `readLoadConfig` — единственная точка входа: читает `process.env` (или
 * переданный словарь — для юнит-тестов), валидирует и возвращает типизированный
 * конфиг. Здесь же — защитные предохранители, без которых опечатка в целевом
 * URL превращает нагрузочный тест в атаку на прод (реальный инцидент, реальные
 * потраченные кредиты — см. описание задачи #34):
 *
 *  1. `QA_LOAD_URL` обязателен и НЕ имеет дефолта — нет «дефолтного хоста»,
 *     который можно случайно засыпать запросами.
 *  2. Если хост цели похож на прод maracuya (`*.maracuya.ru` либо сам apex-
 *     домен) — прогон ОТКАЗЫВАЕТ, пока явно не выставлен `QA_LOAD_ALLOW_PROD=1`.
 *     Матчим намеренно узко (только maracuya.ru), а не общей эвристикой
 *     «похоже на прод» — общие эвристики (без localhost/без dev и т.п.) легко
 *     дают ложные срабатывания на dev/local и приучают всех обходить guard.
 *  3. Конкурентность ограничена `MAX_CONCURRENCY` — защита от случайного DoS
 *     (в т.ч. по своим же стендам).
 */

/** Тип словаря env-переменных (совместим с `process.env`). */
export type EnvVars = Record<string, string | undefined>;

/** Конфиг, который потребляет раннер (см. runner.ts: `runLoad`). */
export interface LoadConfig {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  concurrency: number;
  /** Длительность измеряемой фазы в секундах; undefined, если задан `iterations`. */
  durationSec?: number;
  /** Фиксированное число итераций (суммарно на всех воркеров); перекрывает `durationSec`. */
  iterations?: number;
  /** Число прогревочных запросов ДО измеряемой фазы (в статистику не попадают). */
  warmup: number;
  timeoutMs: number;
}

/** Полный конфиг CLI: `LoadConfig` + порог error rate для кода возврата. */
export interface CliLoadConfig extends LoadConfig {
  /** Максимально допустимый error rate (0..1); undefined — порога нет. */
  maxErrorRate?: number;
}

/** Максимально допустимая конкурентность — предохранитель от случайного DoS. */
export const MAX_CONCURRENCY = 200;

/** Апекс-хосты, которые считаются продом maracuya (сам домен, без поддомена). */
const PROD_EXACT_HOSTS: readonly string[] = ["maracuya.ru"];

/** Суффиксы хостов, которые считаются продом maracuya (любой поддомен). */
const PROD_HOST_SUFFIXES: readonly string[] = [".maracuya.ru"];

/** Прочитать непустую строковую переменную либо вернуть undefined. */
function read(env: EnvVars, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v === "" ? undefined : v;
}

/**
 * Проверяет, похож ли хост на прод maracuya (`*.maracuya.ru` либо сам apex).
 * Сравнение регистронезависимое.
 *
 * @param hostname - хост из URL (например `chat.maracuya.ru`).
 * @returns true, если хост — прод maracuya.
 */
export function isProdHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (PROD_EXACT_HOSTS.includes(h)) return true;
  return PROD_HOST_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

/**
 * Предохранитель безопасности: бросает понятную ошибку, если целевой URL
 * похож на прод maracuya, а явное разрешение не выставлено.
 *
 * @param url - целевой URL нагрузочного теста (полный, с протоколом).
 * @param allowProd - явное разрешение бить по проду (`QA_LOAD_ALLOW_PROD=1`).
 * @throws Error - если `url` невалиден, либо хост похож на прод и `allowProd` не true.
 */
export function assertProdSafety(url: string, allowProd: boolean): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`load/config: QA_LOAD_URL — невалидный URL: '${url}'.`);
  }
  if (isProdHost(parsed.hostname) && !allowProd) {
    throw new Error(
      `load/config: ОТКАЗ ЗАПУСКА. QA_LOAD_URL='${url}' указывает на ПРОД ` +
        `maracuya (хост '${parsed.hostname}'). Нагрузочный тест на прод может ` +
        "расходовать реальные деньги/квоту и влиять на доступность сервиса. " +
        "Если это осознанное решение — явно выставь QA_LOAD_ALLOW_PROD=1.",
    );
  }
}

/**
 * Разбирает и валидирует конкурентность: целое число в диапазоне
 * `(0, MAX_CONCURRENCY]`.
 *
 * @param raw - строковое значение `QA_LOAD_CONCURRENCY`.
 * @returns Число воркеров.
 * @throws Error - при нечисловом/нулевом/отрицательном значении либо превышении `MAX_CONCURRENCY`.
 */
export function parseConcurrency(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `load/config: QA_LOAD_CONCURRENCY должен быть целым положительным ` +
        `числом, получено '${raw}'.`,
    );
  }
  if (n > MAX_CONCURRENCY) {
    throw new Error(
      `load/config: QA_LOAD_CONCURRENCY=${n} превышает предохранитель ` +
        `MAX_CONCURRENCY=${MAX_CONCURRENCY} (защита от случайного DoS).`,
    );
  }
  return n;
}

/** Разбирает и валидирует JSON-объект заголовков (`QA_LOAD_HEADERS`). */
function parseHeaders(raw: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      "load/config: QA_LOAD_HEADERS должен быть валидным JSON-объектом, " +
        `получено '${raw}' (${(err as Error).message}).`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      "load/config: QA_LOAD_HEADERS должен быть JSON-объектом (не массивом/примитивом).",
    );
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    result[k] = String(v);
  }
  return result;
}

/** Разбирает целое неотрицательное число из env-строки. */
function parseNonNegativeInt(raw: string, name: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(
      `load/config: ${name} должен быть целым неотрицательным числом, получено '${raw}'.`,
    );
  }
  return n;
}

/** Разбирает неотрицательное число с плавающей точкой из env-строки. */
function parseNonNegativeFloat(raw: string, name: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(
      `load/config: ${name} должен быть неотрицательным числом, получено '${raw}'.`,
    );
  }
  return n;
}

/**
 * Читает и валидирует конфиг нагрузочного раннера из env.
 *
 * Переменные (см. `.env.example` для полного описания):
 *  - `QA_LOAD_URL` (ОБЯЗАТЕЛЬНА, без дефолта) — целевой URL.
 *  - `QA_LOAD_METHOD` (default `GET`).
 *  - `QA_LOAD_HEADERS` (JSON, default `{}`).
 *  - `QA_LOAD_BODY` (строка тела запроса, default — нет тела).
 *  - `QA_LOAD_CONCURRENCY` (default `5`, максимум `MAX_CONCURRENCY`).
 *  - `QA_LOAD_DURATION_SEC` (default `10`) — игнорируется, если задан `QA_LOAD_ITERATIONS`.
 *  - `QA_LOAD_ITERATIONS` (без дефолта) — если задан, ПЕРЕКРЫВАЕТ длительность.
 *  - `QA_LOAD_WARMUP` (default `0`).
 *  - `QA_LOAD_TIMEOUT_MS` (default `15000`).
 *  - `QA_LOAD_ALLOW_PROD` (`1` — разрешить бить по проду, см. `assertProdSafety`).
 *  - `QA_LOAD_MAX_ERROR_RATE` (без дефолта) — порог для кода возврата CLI.
 *
 * @param env - словарь env-переменных (по умолчанию `process.env`).
 * @returns Валидированный `CliLoadConfig`.
 * @throws Error - при отсутствующем `QA_LOAD_URL`, проде без allow-флага, невалидных значениях.
 */
export function readLoadConfig(env: EnvVars = process.env): CliLoadConfig {
  const url = read(env, "QA_LOAD_URL");
  if (!url) {
    throw new Error(
      "load/config: QA_LOAD_URL обязателен и не имеет дефолта — укажи " +
        "целевой URL явно (защита от случайного прогона против дефолтного/чужого хоста).",
    );
  }

  const allowProd = read(env, "QA_LOAD_ALLOW_PROD") === "1";
  assertProdSafety(url, allowProd);

  const concurrency = parseConcurrency(read(env, "QA_LOAD_CONCURRENCY") ?? "5");

  const iterationsRaw = read(env, "QA_LOAD_ITERATIONS");
  const iterations =
    iterationsRaw !== undefined
      ? parseNonNegativeInt(iterationsRaw, "QA_LOAD_ITERATIONS")
      : undefined;

  // QA_LOAD_ITERATIONS, если задан, ПЕРЕКРЫВАЕТ длительность (по заданию).
  const durationSec =
    iterations !== undefined
      ? undefined
      : parseNonNegativeInt(
          read(env, "QA_LOAD_DURATION_SEC") ?? "10",
          "QA_LOAD_DURATION_SEC",
        );

  const warmup = parseNonNegativeInt(
    read(env, "QA_LOAD_WARMUP") ?? "0",
    "QA_LOAD_WARMUP",
  );
  const timeoutMs = parseNonNegativeInt(
    read(env, "QA_LOAD_TIMEOUT_MS") ?? "15000",
    "QA_LOAD_TIMEOUT_MS",
  );
  if (timeoutMs === 0) {
    throw new Error(
      "load/config: QA_LOAD_TIMEOUT_MS должен быть положительным.",
    );
  }

  const headers = parseHeaders(read(env, "QA_LOAD_HEADERS") ?? "{}");
  const body = read(env, "QA_LOAD_BODY");
  const method = (read(env, "QA_LOAD_METHOD") ?? "GET").toUpperCase();

  const maxErrorRateRaw = read(env, "QA_LOAD_MAX_ERROR_RATE");
  const maxErrorRate =
    maxErrorRateRaw !== undefined
      ? parseNonNegativeFloat(maxErrorRateRaw, "QA_LOAD_MAX_ERROR_RATE")
      : undefined;

  return {
    url,
    method,
    headers,
    body,
    concurrency,
    durationSec,
    iterations,
    warmup,
    timeoutMs,
    maxErrorRate,
  };
}

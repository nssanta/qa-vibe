/**
 * HTTP-нагрузочный раннер (первая версия, задача #34).
 *
 * До этой задачи на платформе не было НИКАКИХ нагрузочных тестов. Playwright
 * не годится для этого (браузерный движок, не про throughput/latency под
 * конкурентной нагрузкой) — раннер работает на уровне чистого HTTP: `N`
 * параллельных «воркеров» бьют в цель через встроенный `fetch`, пока не
 * исчерпаются итерации ЛИБО не истечёт заданная длительность. Никаких внешних
 * npm-зависимостей — только `node:*` + глобальный `fetch`/`AbortController`
 * (политика/CSP запрещают внешние пакеты для этого модуля).
 *
 * Прогрев (`config.warmup`) выполняется ДО измеряемой фазы и в статистику НЕ
 * попадает — греет соединения/кэши цели, чтобы холодный старт не искажал
 * первые замеры измеряемой фазы.
 *
 * Перцентили латентности считаются по ВСЕМ запросам измеряемой фазы, включая
 * таймауты и сетевые ошибки (их латентность — фактическое время до отказа,
 * т.е. до `timeoutMs` для таймаутов) — так отчёт честно показывает то, что
 * реально почувствовал бы пользователь под такой нагрузкой, а не только
 * латентность «счастливых» запросов.
 */

import { summarize, type LatencySummary } from "./stats";
import type { LoadConfig } from "./config";

/** Исход одного запроса: 2xx/3xx — ok; 4xx/5xx — http-error; сеть/таймаут — error. */
export type RequestOutcome = "ok" | "http-error" | "error";

/** Один замер: латентность (мс) + исход (+ HTTP-статус, если ответ был получен). */
export interface RequestSample {
  latencyMs: number;
  outcome: RequestOutcome;
  status?: number;
}

/** Структурированный результат прогона. */
export interface LoadResult {
  totalRequests: number;
  okCount: number;
  httpErrorCount: number;
  networkErrorCount: number;
  errorCount: number;
  /** Доля неуспешных запросов (http-error + error) от общего числа, 0..1. */
  errorRate: number;
  /** Длительность измеряемой фазы (без прогрева), мс. */
  durationMs: number;
  /** Пропускная способность: totalRequests / (durationMs / 1000). */
  rps: number;
  latency: LatencySummary;
}

/** Внедряемые зависимости раннера — чтобы юнит-тесты не ходили в реальную сеть. */
export interface LoadDeps {
  /** Реализация `fetch`; по умолчанию — глобальный `fetch`. */
  fetchImpl?: typeof fetch;
  /** Источник времени в мс; по умолчанию `Date.now`. */
  now?: () => number;
}

/**
 * Выполняет один HTTP-запрос и возвращает замер. НИКОГДА не бросает — сетевые
 * ошибки и таймауты (через `AbortController`) превращаются в `outcome: "error"`.
 *
 * @param config - конфиг раннера (url/method/headers/body/timeoutMs).
 * @param fetchImpl - реализация `fetch`.
 * @param now - источник времени в мс.
 * @returns Замер запроса (латентность + исход).
 */
async function issueRequest(
  config: LoadConfig,
  fetchImpl: typeof fetch,
  now: () => number,
): Promise<RequestSample> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const start = now();
  try {
    const init: RequestInit = {
      method: config.method,
      headers: config.headers,
      signal: controller.signal,
      // Never follow a local target redirect into an unapproved remote load.
      redirect: "error",
    };
    if (config.body !== undefined) init.body = config.body;

    const res = await fetchImpl(config.url, init);
    // Дочитываем тело — под нагрузкой важно освобождать соединение (keep-alive).
    await res.arrayBuffer().catch(() => undefined);
    const latencyMs = now() - start;
    const outcome: RequestOutcome =
      res.status >= 200 && res.status < 400 ? "ok" : "http-error";
    return { latencyMs, outcome, status: res.status };
  } catch {
    // AbortError (таймаут) или сетевая ошибка — не различаем на этом уровне.
    return { latencyMs: now() - start, outcome: "error" };
  } finally {
    clearTimeout(timer);
  }
}

/** Общее состояние остановки цикла воркеров: ЛИБО счётчик итераций, ЛИБО дедлайн. */
interface StopState {
  remaining?: number;
  deadline?: number;
}

/**
 * Цикл одного воркера: шлёт запросы, пока не исчерпан общий счётчик итераций
 * (`state.remaining`) либо не наступил дедлайн (`state.deadline`). Проверка и
 * декремент счётчика — синхронны (без `await` между ними), поэтому безопасно
 * шарить между «параллельными» воркерами: JS однопоточен, гонок нет.
 *
 * @param config - конфиг раннера.
 * @param fetchImpl - реализация `fetch`.
 * @param now - источник времени в мс.
 * @param state - общее состояние остановки (мутируется всеми воркерами).
 * @param out - общий массив, куда воркер добавляет свои замеры.
 */
async function runWorker(
  config: LoadConfig,
  fetchImpl: typeof fetch,
  now: () => number,
  state: StopState,
  out: RequestSample[],
): Promise<void> {
  for (;;) {
    if (state.remaining !== undefined) {
      if (state.remaining <= 0) return;
      state.remaining -= 1;
    } else if (state.deadline !== undefined) {
      if (now() >= state.deadline) return;
    } else {
      return;
    }
    out.push(await issueRequest(config, fetchImpl, now));
  }
}

/**
 * Прогревочный прогон: `count` запросов суммарно, конкурентность —
 * `min(concurrency, count)`. Результаты собираются, но отбрасываются — цель
 * прогрева только в том, чтобы «разогреть» соединения/кэши на стороне цели.
 *
 * @param config - конфиг раннера.
 * @param concurrency - число параллельных воркеров прогрева.
 * @param count - сколько всего прогревочных запросов выполнить.
 * @param fetchImpl - реализация `fetch`.
 * @param now - источник времени в мс.
 */
async function runWarmup(
  config: LoadConfig,
  concurrency: number,
  count: number,
  fetchImpl: typeof fetch,
  now: () => number,
): Promise<void> {
  if (count <= 0) return;
  const state: StopState = { remaining: count };
  const sink: RequestSample[] = [];
  const workers = Array.from({ length: Math.min(concurrency, count) }, () =>
    runWorker(config, fetchImpl, now, state, sink),
  );
  await Promise.all(workers);
}

/**
 * Запускает нагрузочный прогон согласно конфигу и возвращает структурированный
 * результат (счётчики исходов, error rate, RPS, перцентили латентности).
 *
 * Режим измеряемой фазы: если задан `config.iterations` — фиксированное
 * суммарное число запросов на все воркеры; иначе — по длительности
 * `config.durationSec`. Перед измеряемой фазой, если `config.warmup > 0`,
 * выполняется прогрев (см. `runWarmup`), который в результат не попадает.
 *
 * @param config - конфиг раннера (см. `config.ts`: `readLoadConfig`).
 * @param deps - внедряемые зависимости (`fetch`/время) — для юнит-тестов.
 * @returns Структурированный результат прогона.
 */
export async function runLoad(
  config: LoadConfig,
  deps: LoadDeps = {},
): Promise<LoadResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;

  if (config.warmup > 0) {
    await runWarmup(config, config.concurrency, config.warmup, fetchImpl, now);
  }

  const state: StopState =
    config.iterations !== undefined
      ? { remaining: config.iterations }
      : { deadline: now() + (config.durationSec ?? 0) * 1000 };

  const samples: RequestSample[] = [];
  const start = now();
  const workers = Array.from({ length: config.concurrency }, () =>
    runWorker(config, fetchImpl, now, state, samples),
  );
  await Promise.all(workers);
  const durationMs = now() - start;

  const totalRequests = samples.length;
  const okCount = samples.filter((s) => s.outcome === "ok").length;
  const httpErrorCount = samples.filter(
    (s) => s.outcome === "http-error",
  ).length;
  const networkErrorCount = samples.filter((s) => s.outcome === "error").length;
  const errorCount = httpErrorCount + networkErrorCount;
  const errorRate = totalRequests === 0 ? 0 : errorCount / totalRequests;
  const rps = durationMs > 0 ? totalRequests / (durationMs / 1000) : 0;
  const latency = summarize(samples.map((s) => s.latencyMs));

  return {
    totalRequests,
    okCount,
    httpErrorCount,
    networkErrorCount,
    errorCount,
    errorRate,
    durationMs,
    rps,
    latency,
  };
}

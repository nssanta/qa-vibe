/**
 * Общая арифметика по прогонам для «умных» визуальных сводок Дашборда и
 * Аналитики (pass-rate/тренд/разбивка по наборам/здоровье). Вынесено сюда,
 * а не продублировано в каждом разделе, — оба потребителя должны считать
 * ОДИНАКОВО (иначе цифры на Дашборде и в Аналитике разъедутся и это подорвёт
 * доверие к панели).
 *
 * Все функции читают уже загруженный список прогонов (GET /runs, `RunDoc[]`)
 * — новых сетевых запросов не делают.
 */
import { runDurationMs } from "./format";
import type { RunDoc } from "./types";

/** Агрегированная разбивка исходов тестов по одному или нескольким прогонам. */
export interface RunStatBreakdown {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
}

/**
 * Просуммировать `stats` завершённых прогонов. Прогоны без `stats` (ещё
 * выполняются/в очереди) молча пропускаются — это не 0, а «ещё нет данных».
 *
 * @param runs Прогоны (обычно последние N из GET /runs).
 */
export function sumRunStats(runs: RunDoc[]): RunStatBreakdown {
  let passed = 0;
  let failed = 0;
  let flaky = 0;
  let skipped = 0;
  for (const r of runs) {
    const s = r.stats;
    if (s === undefined) continue;
    passed += s.passed;
    failed += s.failed;
    flaky += s.flaky;
    skipped += s.skipped;
  }
  return {
    passed,
    failed,
    flaky,
    skipped,
    total: passed + failed + flaky + skipped,
  };
}

/** Точка тренда pass-rate одного прогона (для спарклайна). */
export interface PassRatePoint {
  seq: number;
  pct: number;
  total: number;
}

/**
 * Собрать хронологический (старые → новые, слева направо на графике) ряд
 * pass-rate% по последним N ЗАВЕРШЁННЫМ прогонам. Прогоны без `stats`
 * пропускаются — тренд считаем только по фактическим результатам, а не по
 * ещё выполняющимся/в очереди прогонам.
 *
 * @param runs Прогоны, отсортированные новые → старые (как отдаёт GET /runs).
 * @param n Сколько последних завершённых прогонов взять в ряд.
 */
export function passRateTrendSeries(
  runs: RunDoc[],
  n: number,
): PassRatePoint[] {
  const finished = runs.filter((r) => r.stats !== undefined).slice(0, n);
  return finished
    .map((r) => {
      const s = r.stats!;
      const total = s.passed + s.failed + s.skipped + s.flaky;
      return {
        seq: r.seq,
        pct: total > 0 ? Math.round((s.passed / total) * 100) : 0,
        total,
      };
    })
    .reverse();
}

/** Разбивка по одному набору (suite) — строка бар-чарта «по наборам» на Дашборде. */
export interface SuiteBreakdownRow extends RunStatBreakdown {
  suite: string;
  runsCount: number;
}

/**
 * Агрегировать `stats` завершённых прогонов по имени набора (`run.suite`).
 *
 * Прогон может быть запущен НЕ именованным suite, а набором сценариев
 * (`scenarios`, см. типы) — тогда `run.suite` не задан. Такие прогоны не
 * теряются молча: попадают в синтетический бакет «свои наборы сценариев»,
 * честно подписанный как отдельная строка.
 *
 * @param runs Прогоны (обычно последние N из GET /runs, уже отфильтрованные
 *   по нужному окну на стороне вызывающего кода).
 */
export function suiteBreakdown(runs: RunDoc[]): SuiteBreakdownRow[] {
  const byName = new Map<string, RunDoc[]>();
  for (const r of runs) {
    if (r.stats === undefined) continue;
    const name =
      r.suite !== undefined && r.suite.trim() !== ""
        ? r.suite
        : "свои наборы сценариев";
    const list = byName.get(name) ?? [];
    list.push(r);
    byName.set(name, list);
  }
  const rows: SuiteBreakdownRow[] = Array.from(byName.entries()).map(
    ([suite, list]) => ({
      suite,
      runsCount: list.length,
      ...sumRunStats(list),
    }),
  );
  rows.sort((a, b) => b.total - a.total);
  return rows;
}

/**
 * Средняя длительность прогонов (мс) по тем из них, для кого длительность
 * вообще посчитана (см. `runDurationMs` — для queued/осиротевших без
 * `finishedAt` вернёт undefined, они выпадают из среднего, а не портят его нулём).
 *
 * @param runs Прогоны для усреднения.
 */
export function averageRunDurationMs(runs: RunDoc[]): number | undefined {
  const durations = runs
    .map((r) => runDurationMs(r))
    .filter((ms): ms is number => ms !== undefined);
  if (durations.length === 0) return undefined;
  return Math.round(
    durations.reduce((sum, ms) => sum + ms, 0) / durations.length,
  );
}

/** Тон плитки/индикатора — те же токены, что StatCard/AnalyticsMeter. */
export type HealthTone = "ok" | "warn" | "err" | "default";

/**
 * Качественная оценка «здоровья» по pass-rate — простыми словами вместо
 * голого процента, специально для владельца-нетехнаря (см. задачу «Аналитика
 * должна быть понятной»). Пороги совпадают с уже принятыми в панели
 * (StatCard pass-rate на Дашборде, AnalyticsMeter tone="auto").
 *
 * @param pct Pass-rate в процентах (0..100).
 * @param total Всего тестов в выборке — 0 означает «данных ещё нет».
 */
export function healthFromPassRate(
  pct: number,
  total: number,
): { label: string; tone: HealthTone } {
  if (total === 0) return { label: "нет данных", tone: "default" };
  if (pct >= 90) return { label: "стабильно", tone: "ok" };
  if (pct >= 70) return { label: "есть трещины", tone: "warn" };
  return { label: "нездорово", tone: "err" };
}

/** Здоровье последних N ПРОГОНОВ (не тестов) — для ambient-индикатора в HudBar. */
export interface RunsHealth {
  /** `err` — среди учтённых прогонов есть падение; `ok` — все прошли; `warn` — иное (напр. только stopped вперемешку с passed, явных падений нет). */
  tone: "ok" | "warn" | "err";
  /** Сколько из учтённых прогонов прошли (passed). */
  passed: number;
  /** Сколько прогонов учтено (только завершённые: passed/failed/error/stopped). */
  total: number;
}

/**
 * «Здоровье» последних N прогонов для ambient-индикатора HUD (см. HudBar) —
 * лёгкий фоновый сигнал «всё ок / есть трещины / есть падения», а не точный
 * pass-rate теста (для него — healthFromPassRate). Смотрим только на
 * ЗАВЕРШЁННЫЕ прогоны — running/queued ещё не о чём судить, молча пропускаем.
 *
 * @param runs Прогоны из GET /runs (порядок — новые → старые, как отдаёт бэк).
 * @param n Сколько последних прогонов брать в окно.
 * @returns `null`, если в окне ещё нет ни одного завершённого прогона (данных пока нет).
 */
export function runsHealth(runs: RunDoc[], n: number): RunsHealth | null {
  const terminal = runs
    .slice(0, n)
    .filter(
      (r) =>
        r.status === "passed" ||
        r.status === "failed" ||
        r.status === "error" ||
        r.status === "stopped",
    );
  if (terminal.length === 0) return null;

  const passed = terminal.filter((r) => r.status === "passed").length;
  const hasFailure = terminal.some(
    (r) => r.status === "failed" || r.status === "error",
  );
  const tone: RunsHealth["tone"] = hasFailure
    ? "err"
    : passed === terminal.length
      ? "ok"
      : "warn";

  return { tone, passed, total: terminal.length };
}

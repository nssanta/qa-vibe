import { useMemo } from "react";
import { getRun } from "../api";
import { ApiErrorBanner } from "./Banner";
import { SkeletonRows, SkeletonStatCards } from "./Skeleton";
import { StatCard } from "./StatCard";
import { StatusBadge } from "./StatusBadge";
import { AnalyticsMeter } from "./AnalyticsMeter";
import { useFetch } from "../hooks";
import { describeRunWhat, formatDateTime, formatDuration, pluralizeRu, runDurationMs, stripAnsi } from "../format";
import { classifyStatus } from "../statusKinds";
import type { RunDetailResponse, RunTestResult } from "../types";

/** Сколько самых заметных падений показывать в списке «Топ-падений». */
const TOP_FAILURES = 6;

/** Иконка принтера для кнопки экспорта отчёта (инлайн-SVG, локально для аналитики). */
function IconPrinter(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 9V3h12v6" />
      <rect x="4" y="9" width="16" height="8" rx="1.5" />
      <path d="M6 17v4h12v-4" />
    </svg>
  );
}

/**
 * Посчитать разбивку passed/failed/skipped/flaky по перечню тестов, когда у
 * прогона ещё нет агрегированных `stats` (например, отчёт открыт по ещё
 * идущему прогону) — производный подсчёт по факту статуса каждого теста.
 *
 * @param perTest Результаты тестов прогона.
 */
function computeCounts(perTest: RunTestResult[]): { passed: number; failed: number; skipped: number; flaky: number } {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let flaky = 0;
  for (const t of perTest) {
    if (t.status === "flaky") {
      flaky++;
      continue;
    }
    const kind = classifyStatus(t.status);
    if (kind === "fail") failed++;
    else if (kind === "skip") skipped++;
    else passed++;
  }
  return { passed, failed, skipped, flaky };
}

/** Квадро-полоска passed/failed/flaky/skipped — StackedBar (Bars.tsx) не различает флаки отдельным сегментом. */
function QuadBar({
  passed,
  failed,
  flaky,
  skipped,
}: {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
}): JSX.Element {
  const total = passed + failed + flaky + skipped;
  if (total === 0) return <div className="an-quad an-quad--empty" title="нет данных" />;
  const seg = (n: number): number => (n / total) * 100;
  return (
    <div
      className="an-quad"
      title={`passed ${passed} · failed ${failed} · flaky ${flaky} · skipped ${skipped}`}
    >
      {passed > 0 && <div className="an-quad__seg an-quad__seg--ok" style={{ width: `${seg(passed)}%` }} />}
      {failed > 0 && <div className="an-quad__seg an-quad__seg--err" style={{ width: `${seg(failed)}%` }} />}
      {flaky > 0 && <div className="an-quad__seg an-quad__seg--warn" style={{ width: `${seg(flaky)}%` }} />}
      {skipped > 0 && <div className="an-quad__seg an-quad__seg--muted" style={{ width: `${seg(skipped)}%` }} />}
    </div>
  );
}

/**
 * Красивый визуальный отчёт выбранного прогона: крупный pass-rate, квадро-разбивка
 * passed/failed/flaky/skipped, длительности, топ-падений и кнопка печати/экспорта.
 *
 * @param seq Номер прогона для отчёта или null, если прогон ещё не выбран.
 */
export function AnalyticsReport({ seq }: { seq: number | null }): JSX.Element {
  const query = useFetch<RunDetailResponse | null>(
    async (signal) => (seq !== null ? getRun(seq, signal) : null),
    { deps: [seq], intervalMs: 20000 },
  );

  const run = query.data?.run;
  const perTest = run?.perTest ?? [];

  const counts = useMemo(() => run?.stats ?? computeCounts(perTest), [run?.stats, perTest]);
  const total = counts.passed + counts.failed + counts.skipped + counts.flaky;
  const passRate = total > 0 ? Math.round((counts.passed / total) * 100) : 0;

  const avgMs = useMemo(() => {
    if (perTest.length === 0) return undefined;
    return Math.round(perTest.reduce((sum, t) => sum + t.durationMs, 0) / perTest.length);
  }, [perTest]);

  const topFailures = useMemo(
    () =>
      perTest
        .filter((t) => classifyStatus(t.status) === "fail" || t.status === "flaky")
        .sort((a, b) => b.durationMs - a.durationMs)
        .slice(0, TOP_FAILURES),
    [perTest],
  );

  const onPrint = (): void => {
    window.print();
  };

  return (
    <section className="panel-block an-report" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Отчёт прогона</h2>
        {run !== undefined && (
          <div className="panel-block__header-actions">
            <button type="button" className="btn-sm an-print-btn" onClick={onPrint} title="Распечатать/сохранить отчёт в PDF">
              <IconPrinter /> Печать / экспорт
            </button>
          </div>
        )}
      </div>

      {seq === null && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Выбери прогон выше</div>
          <div className="empty-state__hint">Сводный отчёт с pass-rate, разбивкой и топ-падениями появится здесь.</div>
        </div>
      )}

      {seq !== null && query.loading && query.data === null && (
        <>
          <SkeletonStatCards count={4} />
          <SkeletonRows rows={4} cols={3} />
        </>
      )}

      {seq !== null && query.error !== null && <ApiErrorBanner error={query.error} />}

      {seq !== null && run !== undefined && (
        <>
          <div className="an-report-head hint">
            Прогон #{run.seq} · {describeRunWhat(run)} · {run.env} · {formatDateTime(run.createdAt)}
            {" · "}
            <StatusBadge status={run.status} />
          </div>

          {total === 0 ? (
            <div className="empty-state">
              <div className="empty-state__title">▸ У прогона пока нет результатов тестов</div>
              <div className="empty-state__hint">
                {run.status === "queued" || run.status === "running"
                  ? "Прогон ещё выполняется — отчёт пересчитается автоматически, как только появятся результаты."
                  : "Раннер не отдал ни одного результата теста."}
              </div>
            </div>
          ) : (
            <>
              <div className="an-hero">
                <div className="an-hero__figure">
                  <span className={`an-hero__pct ${passRate < 70 ? "an-hero__pct--bad" : passRate < 90 ? "an-hero__pct--warn" : ""}`}>
                    {passRate}%
                  </span>
                  <span className="an-hero__sub hint">
                    {counts.passed}/{total} {pluralizeRu(total, ["тест прошёл", "теста прошли", "тестов прошли"])}
                  </span>
                </div>
                <div className="an-hero__meter">
                  <AnalyticsMeter pct={passRate} size="lg" />
                  <QuadBar passed={counts.passed} failed={counts.failed} flaky={counts.flaky} skipped={counts.skipped} />
                </div>
              </div>

              <div className="stat-cards an-report-stats">
                <StatCard label="Passed" value={counts.passed} tone="ok" />
                <StatCard label="Failed" value={counts.failed} tone={counts.failed > 0 ? "err" : "default"} />
                <StatCard label="Flaky" value={counts.flaky} tone={counts.flaky > 0 ? "warn" : "default"} />
                <StatCard label="Skipped" value={counts.skipped} />
                <StatCard label="Длительность" value={formatDuration(runDurationMs(run))} />
                <StatCard label="Ср. тест" value={formatDuration(avgMs)} />
              </div>

              {topFailures.length > 0 && (
                <div className="an-top-fail">
                  <div className="an-section-title">Топ-падений ({topFailures.length})</div>
                  <ul className="an-list">
                    {topFailures.map((t, i) => (
                      <li key={`${t.scenarioId ?? t.title}-${i}`} className="an-list__item an-list__item--fail">
                        <div className="an-list__row">
                          <span className="an-list__title">{t.title}</span>
                          <StatusBadge status={t.status} />
                        </div>
                        <div className="an-list__meta hint">
                          {t.project} · {formatDuration(t.durationMs)}
                        </div>
                        {t.error !== undefined && t.error !== null && t.error !== "" && (
                          <div className="an-list__error">{stripAnsi(t.error).slice(0, 160)}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

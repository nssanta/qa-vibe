import { useMemo } from "react";
import { getTrends } from "../api";
import { getFlaky, isModuleNotReady } from "../api/analytics";
import { PassRateDonut } from "./PassRateDonut";
import { PassRateTrend } from "./PassRateTrend";
import { StatCard } from "./StatCard";
import { StatusBadge } from "./StatusBadge";
import { useFetch } from "../hooks";
import { formatDuration, pluralizeRu } from "../format";
import { averageRunDurationMs, healthFromPassRate, passRateTrendSeries, sumRunStats } from "../runStats";
import type { RunDoc, TrendRow } from "../types";

/** Сколько последних завершённых прогонов кладём в спарклайн-тренд. */
const TREND_WINDOW = 12;
/** Сколько строк показываем в топ-списках падающих/нестабильных тестов. */
const TOP_N = 5;
/** Окно прогонов для флаки-радара сводки — совпадает с дефолтом полного радара ниже. */
const FLAKY_WINDOW = 20;

/**
 * Сводка «Как дела у тестов» — верх раздела «Аналитика». Отвечает на вопрос
 * владельца «хз что тут и зачем» простыми индикаторами БЕЗ жаргона: здоровье
 * набора одним словом, pass-rate и его тренд, сколько прогонов/тестов
 * посчитано, среднее время прогона, топ падающих и нестабильных тестов.
 *
 * Данные о прогонах переиспользуют уже загруженный список родителя
 * (`AnalyticsSection`, тот же `GET /runs`, что и для пикера ниже) — повторного
 * запроса не делает. Топ падающих/нестабильных — свои лёгкие независимые
 * опросы (`/trends`, `/flaky`), как и остальные блоки раздела: 404/501
 * трактуются как «модуль ещё не подключён», а не как сбой.
 *
 * @param runs Прогоны из общего опроса AnalyticsSection (любые статусы, новые → старые).
 */
export function AnalyticsOverview({ runs }: { runs: RunDoc[] }): JSX.Element {
  const finishedRuns = useMemo(() => runs.filter((r) => r.stats !== undefined), [runs]);
  const counts = useMemo(() => sumRunStats(finishedRuns), [finishedRuns]);
  const trendPoints = useMemo(() => passRateTrendSeries(runs, TREND_WINDOW), [runs]);
  const avgMs = useMemo(() => averageRunDurationMs(finishedRuns), [finishedRuns]);
  const pct = counts.total > 0 ? Math.round((counts.passed / counts.total) * 100) : 0;
  const health = healthFromPassRate(pct, counts.total);

  const trendsQuery = useFetch((signal) => getTrends(signal), { intervalMs: 30000 });
  const topFailing = useMemo(() => {
    const rows = trendsQuery.data?.trends ?? [];
    return [...rows]
      .filter((r) => r.total > 0)
      .sort((a, b) => a.passed / a.total - b.passed / b.total)
      .slice(0, TOP_N);
  }, [trendsQuery.data]);

  const flakyQuery = useFetch((signal) => getFlaky({ window: FLAKY_WINDOW, limit: TOP_N }, signal), {
    intervalMs: 30000,
  });
  const flakyNotReady = isModuleNotReady(flakyQuery.error);
  const topFlaky = useMemo(
    () => [...(flakyQuery.data?.flaky ?? [])].sort((a, b) => b.score - a.score).slice(0, TOP_N),
    [flakyQuery.data],
  );

  return (
    <section className="panel-block an-overview" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Как дела у тестов</h2>
      </div>
      <p className="help-lead">
        Общая картина за последние {finishedRuns.length}{" "}
        {pluralizeRu(finishedRuns.length, ["прогон", "прогона", "прогонов"])}: устойчивы ли тесты, сколько обычно
        занимает прогон и какие тесты чаще всего мешают доверять результату.
      </p>

      {finishedRuns.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__title">▸ Пока не по чему считать сводку</div>
          <div className="empty-state__hint">Появится, как только завершится хотя бы один прогон.</div>
        </div>
      ) : (
        <>
          <div className="stat-cards an-overview-stats">
            <StatCard label="Здоровье" value={health.label} tone={health.tone} />
            <StatCard label="Pass-rate" value={`${pct}%`} hint={`${counts.passed}/${counts.total} тестов`} tone={health.tone} />
            <StatCard label="Прогонов учтено" value={finishedRuns.length} />
            <StatCard label="Тестов учтено" value={counts.total} />
            <StatCard label="Среднее время прогона" value={formatDuration(avgMs)} />
          </div>

          <div className="an-overview-charts">
            <div className="an-overview-cell">
              <div className="an-section-title">Композиция pass-rate</div>
              <PassRateDonut counts={counts} />
            </div>
            <div className="an-overview-cell">
              <div className="an-section-title">Тренд pass-rate · {trendPoints.length} прогонов</div>
              <PassRateTrend points={trendPoints} />
            </div>
          </div>

          <div className="an-overview-tops">
            <div className="an-overview-top">
              <div className="an-section-title">Топ падающих тестов</div>
              <p className="hint an-overview-top__lead">
                Тесты, которые чаще всего заканчиваются неудачей стабильно, а не время от времени.
              </p>
              {topFailing.length === 0 ? (
                <div className="hint">Пока нет тестов с падениями — либо всё стабильно, либо мало данных.</div>
              ) : (
                <ul className="an-list">
                  {topFailing.map((r: TrendRow) => {
                    const rowPct = r.total > 0 ? Math.round((r.passed / r.total) * 100) : 0;
                    return (
                      <li key={`${r._id.scenario ?? "null"}-${r._id.title}`} className="an-list__item an-list__item--fail">
                        <div className="an-list__row">
                          <span className="an-list__title">{r._id.title}</span>
                          <span className="hint">
                            {rowPct}% из {r.total}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="an-overview-top">
              <div className="an-section-title">Топ нестабильных тестов</div>
              <p className="hint an-overview-top__lead">
                «Нестабильный» (флаки) — тест то проходит, то падает без изменений в коде. Такому результату нельзя
                доверять с первого раза.
              </p>
              {flakyNotReady ? (
                <div className="hint">Радар нестабильности ещё не подключён на бэкенде.</div>
              ) : topFlaky.length === 0 ? (
                <div className="hint">Нестабильных тестов не найдено за последние {FLAKY_WINDOW} прогонов.</div>
              ) : (
                <ul className="an-list">
                  {topFlaky.map((r, i) => (
                    <li key={`${r.testId}-${i}`} className="an-list__item an-list__item--warn">
                      <div className="an-list__row">
                        <span className="an-list__title">{r.title ?? r.testId}</span>
                        {r.lastStatus !== undefined && <StatusBadge status={r.lastStatus} />}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

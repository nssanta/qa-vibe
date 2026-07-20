import { useMemo, useState } from "react";
import { getRuns, getRun, getTrends } from "../api";
import { ApiErrorBanner } from "../components/Banner";
import { LiveDot } from "../components/LiveDot";
import { SkeletonRows } from "../components/Skeleton";
import { Sparkline, type SparkOutcome } from "../components/Sparkline";
import { Switch } from "../components/Switch";
import { useFetch } from "../hooks";
import { formatDuration, pluralizeRu } from "../format";
import { classifyStatus } from "../statusKinds";
import type { RunDoc, TrendRow } from "../types";

const HISTORY_RUNS = 12;
const SPARK_POINTS = 10;

/** Столбик прогресс-бара pass-rate. */
function PassRateBar({ passed, total }: { passed: number; total: number }): JSX.Element {
  const pct = total > 0 ? Math.round((passed / total) * 100) : 0;
  const low = total > 0 && pct < 80;
  const color = pct >= 90 ? "var(--c-ok)" : pct >= 80 ? "var(--c-warn)" : "var(--c-err)";
  return (
    <div className={`pass-rate ${low ? "pass-rate--low" : ""}`}>
      <div className="pass-rate__track">
        <div className="pass-rate__fill" style={{ width: `${pct}%`, background: color }} />
      </div>
      <span className="pass-rate__label">
        {passed}/{total} ({pct}%)
      </span>
    </div>
  );
}

/**
 * Собрать историю исходов по сценариям из деталок последних прогонов.
 * Ключ — пара (scenarioId, title), как группирует агрегат /trends.
 *
 * @param runs Прогоны с заполненным perTest, от старых к новым.
 */
function buildSparklineMap(runs: RunDoc[]): Map<string, SparkOutcome[]> {
  const map = new Map<string, SparkOutcome[]>();
  for (const run of runs) {
    for (const t of run.perTest ?? []) {
      const key = `${t.scenarioId ?? "null"}||${t.title}`;
      const list = map.get(key) ?? [];
      list.push(classifyStatus(t.status));
      map.set(key, list);
    }
  }
  return map;
}

/** Ключ сортировки. "smart" — по умолчанию: проблемные и часто гоняемые вверх. */
type SortKey = "smart" | "passRate" | "avgMs";

/** Страница трендов: сводка pass-rate/средней длительности + спарклайн истории. */
export function TrendsSection(): JSX.Element {
  const trendsQuery = useFetch((signal) => getTrends(signal), { intervalMs: 15000 });

  // История для спарклайнов: список последних прогонов + их деталка (perTest).
  // Отдельный, более редкий опрос — N+1 запросов (getRuns + getRun на каждый),
  // не нужно гонять его так же часто, как лёгкий агрегат /trends.
  const historyQuery = useFetch(
    async (signal) => {
      const list = await getRuns(HISTORY_RUNS, signal);
      const finished = list.runs.filter((r) => r.stats !== undefined);
      const details = await Promise.all(finished.map((r) => getRun(r.seq, signal)));
      // getRuns отдаёт новые→старые; для спарклайна нужно старые→новые.
      return details.map((d) => d.run).reverse();
    },
    { intervalMs: 30000 },
  );

  const sparklineMap = useMemo(() => buildSparklineMap(historyQuery.data ?? []), [historyQuery.data]);

  // По умолчанию — «умная» сортировка: проблемные (есть падения / низкий pass-rate)
  // и часто гоняемые вверх. Клик по колонке переключает на явную сортировку.
  const [sortKey, setSortKey] = useState<SortKey>("smart");
  const [ascending, setAscending] = useState(true);
  // По умолчанию прячем никогда не гонявшиеся (0 прогонов) — они дают «кашу из
  // нулей». Тумблер показывает их все.
  const [showNeverRun, setShowNeverRun] = useState(false);

  const allRows = trendsQuery.data?.trends ?? [];
  const neverRunCount = useMemo(() => allRows.filter((r) => r.total === 0).length, [allRows]);

  const sorted = useMemo(() => {
    let rows = [...allRows];
    if (!showNeverRun) rows = rows.filter((r) => r.total > 0);

    const passRate = (r: TrendRow): number => (r.total > 0 ? r.passed / r.total : 1);
    rows.sort((a, b) => {
      if (sortKey === "avgMs") {
        return ascending ? a.avgMs - b.avgMs : b.avgMs - a.avgMs;
      }
      if (sortKey === "passRate") {
        return ascending ? passRate(a) - passRate(b) : passRate(b) - passRate(a);
      }
      // smart: сперва проблемные (ниже pass-rate), при равенстве — чаще гоняемые.
      const pr = passRate(a) - passRate(b);
      if (Math.abs(pr) > 1e-9) return pr;
      return b.total - a.total;
    });
    return rows;
  }, [allRows, sortKey, ascending, showNeverRun]);

  const onSort = (key: "passRate" | "avgMs"): void => {
    if (key === sortKey) setAscending(!ascending);
    else {
      setSortKey(key);
      setAscending(true);
    }
  };

  const sortArrow = (key: "passRate" | "avgMs"): string =>
    sortKey === key ? (ascending ? "▲" : "▼") : "";

  const showSkeleton = trendsQuery.loading && trendsQuery.data === null;

  return (
    <div className="page">
      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Тренды по сценариям</h2>
          <LiveDot updatedAt={trendsQuery.updatedAt} intervalMs={15000} stalled={trendsQuery.error !== null} />
        </div>

        <p className="help-lead trends-lead">
          Насколько стабилен каждый сценарий: <strong>pass-rate</strong> — доля успешных прогонов,{" "}
          <strong>история</strong> — как он вёл себя в последних {SPARK_POINTS} прогонах,{" "}
          <strong>длительность</strong> — сколько идёт в среднем. Сверху — самые проблемные и часто гоняемые.
        </p>

        {(neverRunCount > 0 || showNeverRun) && (
          <div className="trends-controls">
            <Switch
              checked={showNeverRun}
              onChange={setShowNeverRun}
              label={`Показать не запускавшиеся${neverRunCount > 0 ? ` (${neverRunCount})` : ""}`}
            />
            <span className="hint">
              по умолчанию скрыты сценарии без единого прогона — чтобы не было каши из нулей
            </span>
          </div>
        )}

        {trendsQuery.error !== null && <ApiErrorBanner error={trendsQuery.error} />}
        {showSkeleton && <SkeletonRows rows={8} cols={4} />}
        {!showSkeleton && sorted.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">
              {allRows.length === 0 ? "▸ Данных для трендов пока нет" : "▸ Все сценарии ещё не запускались"}
            </div>
            <div className="empty-state__hint">
              {allRows.length === 0 ? (
                <>
                  Тренды считаются по завершённым прогонам. Запусти хотя бы один прогон на Дашборде — статистика
                  pass-rate и история появятся здесь.
                </>
              ) : (
                <>
                  Ни один сценарий пока не гоняли. Включи тумблер «Показать не запускавшиеся» выше, чтобы увидеть
                  весь список.
                </>
              )}
            </div>
          </div>
        )}

        {sorted.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Сценарий</th>
                  <th className="table__sortable" onClick={() => onSort("passRate")} title="Сортировать по pass-rate">
                    Pass-rate {sortArrow("passRate")}
                  </th>
                  <th>История ({SPARK_POINTS})</th>
                  <th
                    className="table__sortable"
                    onClick={() => onSort("avgMs")}
                    title="Сортировать по средней длительности"
                  >
                    Ср. длительность {sortArrow("avgMs")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((row: TrendRow) => {
                  const key = `${row._id.scenario ?? "null"}||${row._id.title}`;
                  const outcomes = (sparklineMap.get(key) ?? []).slice(-SPARK_POINTS);
                  const pct = row.total > 0 ? row.passed / row.total : 1;
                  return (
                    <tr key={key} className={pct < 0.8 ? "table__row--danger" : undefined}>
                      <td>
                        <div className="trends-scenario">{row._id.title}</div>
                        {row._id.scenario !== null && <span className="hint">{row._id.scenario}</span>}
                      </td>
                      <td>
                        <PassRateBar passed={row.passed} total={row.total} />
                        <span className="hint trends-runs">
                          {row.total} {pluralizeRu(row.total, ["прогон", "прогона", "прогонов"])}
                        </span>
                      </td>
                      <td>
                        <Sparkline outcomes={outcomes} />
                      </td>
                      <td>{formatDuration(row.avgMs)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

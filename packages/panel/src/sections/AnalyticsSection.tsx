import { useEffect, useMemo, useState } from "react";
import { getRuns } from "../api";
import { AnalyticsDiff } from "../components/AnalyticsDiff";
import { AnalyticsFlaky } from "../components/AnalyticsFlaky";
import { AnalyticsKnownIssues } from "../components/AnalyticsKnownIssues";
import { AnalyticsOverview } from "../components/AnalyticsOverview";
import { AnalyticsReport } from "../components/AnalyticsReport";
import { ApiErrorBanner } from "../components/Banner";
import { Select } from "../components/Select";
import { useFetch } from "../hooks";
import { describeRunWhat, formatDateTime } from "../format";
import "../styles/analytics.css";

/** Сколько последних прогонов подтягивать для выбора «прогона для анализа». */
const RUNS_FOR_PICKER = 50;

/**
 * Раздел «Аналитика»: выбор прогона (общий для отчёта и диффа) + четыре
 * визуальных блока — отчёт прогона, дифф против базы, флаки-радар и известные
 * проблемы. Каждый блок сам переживает 404/501 (эндпоинт ещё не подключён на
 * бэке) — секция в целом не падает и не блокируется, даже если бэк-агент ещё
 * не доделал часть контракта.
 */
export function AnalyticsSection(): JSX.Element {
  const runsQuery = useFetch((signal) => getRuns(RUNS_FOR_PICKER, signal), { intervalMs: 15000 });
  const runs = runsQuery.data?.runs ?? [];
  // Отчёт/дифф имеют смысл только для завершённых прогонов (со stats) —
  // running/queued ещё нечего анализировать целиком.
  const finishedRuns = useMemo(() => runs.filter((r) => r.stats !== undefined), [runs]);

  const [seq, setSeq] = useState<number | null>(null);
  const [against, setAgainst] = useState<string>("prev");

  // Автовыбор самого свежего завершённого прогона при первой загрузке списка
  // (getRuns отдаёт новые → старые, см. api.ts).
  useEffect(() => {
    if (seq === null && finishedRuns.length > 0) {
      setSeq(finishedRuns[0]!.seq);
    }
  }, [finishedRuns, seq]);

  const runOptions = useMemo(
    () =>
      finishedRuns.map((r) => ({
        value: String(r.seq),
        label: `#${r.seq} · ${describeRunWhat(r)} · ${r.env} · ${formatDateTime(r.createdAt)}`,
      })),
    [finishedRuns],
  );

  const againstOptions = useMemo(
    () => [
      { value: "prev", label: "предыдущий прогон" },
      { value: "golden", label: "эталон (golden)" },
      ...finishedRuns.filter((r) => r.seq !== seq).map((r) => ({ value: String(r.seq), label: `прогон #${r.seq}` })),
    ],
    [finishedRuns, seq],
  );

  return (
    <div className="page">
      <AnalyticsOverview runs={runs} />

      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Разбор одного прогона</h2>
        </div>
        <p className="help-lead">
          Выбери прогон — ниже соберутся его отчёт и сравнение с базой (что нового сломалось, что починили). Радар
          нестабильных тестов и известные проблемы ниже считаются независимо от выбора — по всей истории.
        </p>

        {runsQuery.error !== null && <ApiErrorBanner error={runsQuery.error} />}

        {!runsQuery.loading && runs.length === 0 && runsQuery.error === null && (
          <div className="empty-state">
            <div className="empty-state__title">▸ Прогонов пока нет</div>
            <div className="empty-state__hint">Запусти хотя бы один прогон на Дашборде — аналитика появится здесь.</div>
          </div>
        )}

        {!runsQuery.loading && runs.length > 0 && finishedRuns.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">▸ Ни один прогон ещё не завершился</div>
            <div className="empty-state__hint">Отчёт и дифф считаются по завершённым прогонам — дождись первого результата.</div>
          </div>
        )}

        {finishedRuns.length > 0 && (
          <div className="an-toolbar">
            <label className="an-field an-field--wide">
              <span>Прогон для анализа</span>
              <Select
                value={seq !== null ? String(seq) : ""}
                onChange={(v) => setSeq(Number(v))}
                options={runOptions}
                ariaLabel="Прогон для анализа"
              />
            </label>
            <label className="an-field">
              <span>Сравнивать с</span>
              <Select value={against} onChange={setAgainst} options={againstOptions} ariaLabel="База сравнения для диффа" />
            </label>
          </div>
        )}
      </section>

      <AnalyticsReport seq={seq} />
      <AnalyticsDiff seq={seq} against={against} />
      <AnalyticsFlaky />
      <AnalyticsKnownIssues />
    </div>
  );
}

import { useMemo, useState } from "react";
import { getFlaky, isModuleNotReady, type FlakyResponse } from "../api/analytics";
import { ApiErrorBanner, Banner } from "./Banner";
import { AnalyticsMeter } from "./AnalyticsMeter";
import { Select } from "./Select";
import { SkeletonRows } from "./Skeleton";
import { StatusBadge } from "./StatusBadge";
import { KNOWN_ENVS, ENV_LABELS } from "../constants";
import { useFetch } from "../hooks";
import { pluralizeRu } from "../format";

const DEFAULT_WINDOW = 20;
const DEFAULT_LIMIT = 30;

/** Треугольник-предупреждение для заголовка радара (инлайн-SVG, локально для аналитики). */
function IconRadar(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
    </svg>
  );
}

/**
 * Флаки-радар: нестабильные тесты за окно последних прогонов, отсортированы
 * по score (нестабильнее — выше). Свои фильтры env/окно, независимые от
 * выбора прогона в остальных панелях аналитики.
 */
export function AnalyticsFlaky(): JSX.Element {
  const [env, setEnv] = useState<string>("");
  const [windowRuns, setWindowRuns] = useState<number>(DEFAULT_WINDOW);

  const query = useFetch<FlakyResponse | null>(
    async (signal) => getFlaky({ window: windowRuns, env: env !== "" ? env : undefined, limit: DEFAULT_LIMIT }, signal),
    { deps: [windowRuns, env], intervalMs: 30000 },
  );

  const rows = useMemo(() => {
    const list = query.data?.flaky ?? [];
    return [...list].sort((a, b) => b.score - a.score);
  }, [query.data]);

  const notReady = isModuleNotReady(query.error);

  const envOptions = [{ value: "", label: "Все окружения" }, ...KNOWN_ENVS.map((e) => ({ value: e, label: ENV_LABELS[e] ?? e }))];

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>
          <IconRadar /> Нестабильные тесты (флаки-радар)
        </h2>
        {query.data !== null && (
          <span className="hint">
            {query.data?.runsUsed ?? 0} {pluralizeRu(query.data?.runsUsed ?? 0, ["прогон", "прогона", "прогонов"])} в окне
          </span>
        )}
      </div>

      <p className="help-lead">
        «Нестабильный» (флаки) — тест, который то проходит, то падает без каких-либо изменений в коде: ему нельзя
        доверять с первого раза. Ниже — какие тесты чаще всего так себя ведут за последние N прогонов, самые
        нестабильные — сверху (по score: чем выше, тем чаще тест «мигает»).
      </p>

      <div className="an-toolbar">
        <label className="an-field">
          <span>Окружение</span>
          <Select value={env} onChange={setEnv} options={envOptions} ariaLabel="Окружение флаки-радара" />
        </label>
        <label className="an-field an-field--num">
          <span>Окно (прогонов)</span>
          <input
            type="number"
            className="an-num-input"
            min={5}
            max={200}
            value={windowRuns}
            onChange={(e) => {
              const v = Number(e.target.value);
              setWindowRuns(Number.isFinite(v) && v > 0 ? v : DEFAULT_WINDOW);
            }}
          />
        </label>
      </div>

      {query.loading && query.data === null && <SkeletonRows rows={5} cols={4} />}
      {notReady && <Banner kind="info">Флаки-радар ещё не подключён на бэкенде — появится, когда бэк-агент доделает эндпоинт.</Banner>}
      {query.error !== null && !notReady && <ApiErrorBanner error={query.error} />}

      {!query.loading && query.error === null && rows.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Флаки не найдены</div>
          <div className="empty-state__hint">
            Либо тесты за последние {windowRuns} {pluralizeRu(windowRuns, ["прогон", "прогона", "прогонов"])} стабильны, либо данных пока
            мало — попробуй увеличить окно.
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Тест</th>
                <th>Score</th>
                <th>Flips</th>
                <th>Появления</th>
                <th>Последний статус</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const pct = r.score <= 1 ? r.score * 100 : Math.min(100, r.score);
                return (
                  <tr key={`${r.testId}-${i}`}>
                    <td>
                      <div className="an-list__title">{r.title ?? r.testId}</div>
                      {r.project !== undefined && <span className="hint">{r.project}</span>}
                    </td>
                    <td>
                      <AnalyticsMeter pct={pct} tone="auto-inverse" caption={r.score <= 1 ? r.score.toFixed(2) : String(r.score)} />
                    </td>
                    <td>{r.flips}</td>
                    <td>
                      {r.appearances !== undefined
                        ? `${r.failures ?? "—"}/${r.appearances}`
                        : "—"}
                    </td>
                    <td>{r.lastStatus !== undefined ? <StatusBadge status={r.lastStatus} /> : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

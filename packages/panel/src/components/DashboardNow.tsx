import { AnalyticsMeter } from "./AnalyticsMeter";
import { StatusBadge } from "./StatusBadge";
import type { Route } from "../hooks";
import { describeRunWhat, formatDuration, runDurationMs } from "../format";
import type { RunDoc } from "../types";

/** Сначала выполняющиеся, потом ждущие очереди; внутри группы — кто ждёт дольше, тот выше. */
function sortActive(runs: RunDoc[]): RunDoc[] {
  const order: Record<string, number> = { running: 0, queued: 1 };
  return [...runs].sort((a, b) => {
    const byStatus = (order[a.status] ?? 2) - (order[b.status] ?? 2);
    if (byStatus !== 0) return byStatus;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

/**
 * «Сейчас» — что происходит прямо в эту минуту: идущие (running) и ждущие
 * очереди (queued) прогоны. Данные — тот же список прогонов, что уже
 * опрашивает Дашборд (`GET /runs`, интервал 5с) — отдельного опроса не заводим,
 * просто фильтруем по статусу, чтобы не грузить control-plane лишний раз.
 *
 * @param runs Прогоны из общего опроса Дашборда (любые статусы, новые → старые).
 * @param navigate Переход в деталку прогона по клику на карточку.
 */
export function DashboardNow({
  runs,
  navigate,
  onLaunch,
}: {
  runs: RunDoc[];
  navigate: (route: Route) => void;
  onLaunch?: () => void;
}): JSX.Element {
  const active = sortActive(
    runs.filter((r) => r.status === "running" || r.status === "queued"),
  );

  if (active.length === 0) {
    return (
      <div className="empty-state dash-now__quiet">
        <div className="empty-state__title">Нет активных прогонов</div>
        <div className="empty-state__hint">
          Очередь свободна. Можно запускать следующую проверку.
        </div>
        {onLaunch && (
          <button type="button" className="link-button" onClick={onLaunch}>
            Настроить прогон →
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="dash-now__list">
      {active.map((run) => {
        const running = run.status === "running";
        const progress = run.progress;
        const pct =
          progress !== undefined && progress !== null && progress.total > 0
            ? Math.min(100, Math.round((progress.done / progress.total) * 100))
            : null;
        const elapsedMs = running
          ? runDurationMs(run)
          : Date.now() - new Date(run.createdAt).getTime();
        const live = run.live === true && running;

        return (
          <button
            type="button"
            key={run.seq}
            className={`dash-now-card dash-now-card--${running ? "running" : "queued"}`}
            onClick={() => navigate({ name: "run-detail", seq: run.seq })}
            title={`Открыть прогон #${run.seq}`}
          >
            <span className="dash-now-card__head">
              <StatusBadge status={run.status} />
              <span className="dash-now-card__what">
                {describeRunWhat(run)}
              </span>
              <span className="dash-now-card__env hint">{run.env}</span>
              {live && (
                <span className="live-chip" aria-hidden="true">
                  👁 LIVE
                </span>
              )}
            </span>
            <span className="dash-now-card__foot">
              {pct !== null && progress !== null && progress !== undefined && (
                <span className="dash-now-card__progress">
                  <AnalyticsMeter
                    pct={pct}
                    tone="ok"
                    size="sm"
                    caption={`${progress.done}/${progress.total}`}
                  />
                </span>
              )}
              <span className="dash-now-card__elapsed hint">
                {running
                  ? `идёт ${formatDuration(elapsedMs)}`
                  : `в очереди ${formatDuration(elapsedMs)}`}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

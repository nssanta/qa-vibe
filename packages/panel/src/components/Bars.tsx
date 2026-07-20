import { formatDuration } from "../format";

/** Мини-стек-полоска passed/failed/skipped для строки таблицы прогонов. */
export function StackedBar({
  passed,
  failed,
  skipped,
}: {
  passed: number;
  failed: number;
  skipped: number;
}): JSX.Element {
  const total = passed + failed + skipped;
  if (total === 0) {
    return <div className="stacked-bar stacked-bar--empty" title="нет данных" />;
  }
  const pctPassed = (passed / total) * 100;
  const pctFailed = (failed / total) * 100;
  const pctSkipped = (skipped / total) * 100;

  return (
    <div className="stacked-bar" title={`passed ${passed} / failed ${failed} / skipped ${skipped}`}>
      {pctPassed > 0 && <div className="stacked-bar__seg stacked-bar__seg--ok" style={{ width: `${pctPassed}%` }} />}
      {pctFailed > 0 && <div className="stacked-bar__seg stacked-bar__seg--err" style={{ width: `${pctFailed}%` }} />}
      {pctSkipped > 0 && (
        <div className="stacked-bar__seg stacked-bar__seg--muted" style={{ width: `${pctSkipped}%` }} />
      )}
    </div>
  );
}

/** Полоска длительности теста относительно самого долгого в текущей выборке. */
export function DurationBar({ ms, maxMs }: { ms: number; maxMs: number }): JSX.Element {
  const pct = maxMs > 0 ? Math.max(4, Math.round((ms / maxMs) * 100)) : 0;
  return (
    <div className="duration-bar">
      <div className="duration-bar__track">
        <div className="duration-bar__fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="duration-bar__label">{formatDuration(ms)}</span>
    </div>
  );
}

import { healthFromPassRate, type RunStatBreakdown } from "../runStats";

const SIZE = 132;
const R = 50; // радиус кольца — согласован с CSS .dash-donut__seg (stroke-width там же)
const CIRC = 2 * Math.PI * R;
const GAP = 3; // px зазор поверхности между сегментами кольца (маркер-спека dataviz)

/** Порядок и подписи сегментов — статус-цвета темы, НЕ выдуманные категориальные хью. */
const SEGMENTS: { key: keyof Omit<RunStatBreakdown, "total">; label: string; colorVar: string }[] = [
  { key: "passed", label: "Прошли", colorVar: "var(--c-ok)" },
  { key: "failed", label: "Упали", colorVar: "var(--c-err)" },
  { key: "flaky", label: "Нестабильные", colorVar: "var(--c-warn)" },
  { key: "skipped", label: "Пропущены", colorVar: "var(--c-muted)" },
];

/**
 * Кольцевая диаграмма композиции прогонов: passed/failed/flaky/skipped
 * статус-цветами темы (ok/err/warn/muted) — те же токены, что StatusBadge и
 * StackedBar. В центре — крупный pass-rate с качественной оценкой
 * («стабильно» / «есть трещины» / «нездорово»). Легенда снизу — прямые
 * русские подписи и числа, идентичность НЕ только цветом сегмента.
 *
 * Тултип — нативный `<title>` на каждом сегменте (как и у остальных
 * мини-графиков панели, см. StackedBar/QuadBar) + лёгкий hover/focus-лифт
 * толщины сегмента через CSS.
 *
 * @param counts Разбивка passed/failed/flaky/skipped (см. runStats.ts).
 */
export function PassRateDonut({ counts }: { counts: RunStatBreakdown }): JSX.Element {
  const { total } = counts;

  if (total === 0) {
    return (
      <div className="dash-donut dash-donut--empty">
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label="Недостаточно данных для pass-rate">
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" className="dash-donut__track" />
        </svg>
        <div className="dash-donut__center">
          <span className="dash-donut__pct hint">—</span>
          <span className="dash-donut__sub hint">нет данных</span>
        </div>
      </div>
    );
  }

  const pct = Math.round((counts.passed / total) * 100);
  const health = healthFromPassRate(pct, total);

  let cumulative = 0;
  const arcs = SEGMENTS.map((seg) => {
    const value = counts[seg.key];
    const frac = total > 0 ? value / total : 0;
    const segLen = Math.max(0, frac * CIRC - (value > 0 ? GAP : 0));
    const offset = -cumulative;
    cumulative += frac * CIRC;
    return { ...seg, value, frac, segLen, offset };
  }).filter((a) => a.value > 0);

  return (
    <div className="dash-donut">
      <div className="dash-donut__ring-wrap">
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`Pass-rate ${pct}%, ${health.label}`}>
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" className="dash-donut__track" />
          <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
            {arcs.map((a) => (
              <circle
                key={a.key}
                cx={SIZE / 2}
                cy={SIZE / 2}
                r={R}
                fill="none"
                stroke={a.colorVar}
                strokeDasharray={`${a.segLen} ${Math.max(0, CIRC - a.segLen)}`}
                strokeDashoffset={a.offset}
                strokeLinecap="butt"
                tabIndex={0}
                className="dash-donut__seg"
              >
                <title>{`${a.label}: ${a.value} (${Math.round(a.frac * 100)}%)`}</title>
              </circle>
            ))}
          </g>
        </svg>
        <div className="dash-donut__center">
          <span className={`dash-donut__pct dash-donut__pct--${health.tone}`}>{pct}%</span>
          <span className="dash-donut__sub hint">
            {counts.passed}/{total}
          </span>
        </div>
      </div>
      <ul className="dash-donut__legend">
        {SEGMENTS.filter((s) => counts[s.key] > 0).map((s) => (
          <li key={s.key} className="dash-donut__legend-item">
            <span className="dash-donut__legend-dot" style={{ background: s.colorVar }} aria-hidden="true" />
            <span className="dash-donut__legend-label">{s.label}</span>
            <span className="dash-donut__legend-value hint">{counts[s.key]}</span>
          </li>
        ))}
      </ul>
      <div className={`dash-donut__health dash-donut__health--${health.tone}`}>▸ {health.label}</div>
    </div>
  );
}

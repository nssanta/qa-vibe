import { healthFromPassRate, type PassRatePoint } from "../runStats";

const HEIGHT = 64;
const PAD_Y = 10;
const PAD_X = 6;
const POINT_GAP = 26;

/**
 * Спарклайн-тренд pass-rate% по последним прогонам (старые → новые, слева
 * направо) — единая линия (одна метрика, не идентичность серии), акцентным
 * цветом темы + подложка 10%. Точки — нативный `<title>` тултип (прогон,
 * %, из скольки тестов); значение на конце линии подписано прямо (marks-спека
 * «Lines → value at the end»), цвет подписи — по тем же порогам «здоровья»,
 * что и на кольце (PassRateDonut) и в StatCard pass-rate.
 *
 * @param points Хронологический ряд (см. `passRateTrendSeries` в runStats.ts).
 */
export function PassRateTrend({ points }: { points: PassRatePoint[] }): JSX.Element {
  if (points.length === 0) {
    return <div className="dash-trend dash-trend--empty hint">недостаточно завершённых прогонов для тренда</div>;
  }

  const width = Math.max(140, points.length * POINT_GAP - POINT_GAP + PAD_X * 2 + 8);
  const innerW = width - PAD_X * 2;
  const xAt = (i: number): number => (points.length === 1 ? width / 2 : PAD_X + (i / (points.length - 1)) * innerW);
  const yAt = (pct: number): number => PAD_Y + (1 - pct / 100) * (HEIGHT - PAD_Y * 2);

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.pct).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${xAt(points.length - 1).toFixed(1)},${HEIGHT - PAD_Y} L${xAt(0).toFixed(1)},${HEIGHT - PAD_Y} Z`;

  const last = points[points.length - 1]!;
  const tone = healthFromPassRate(last.pct, last.total).tone;

  return (
    <div className="dash-trend">
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Тренд pass-rate по ${points.length} прогонам, последний ${last.pct}%`}
        preserveAspectRatio="none"
      >
        {points.length > 1 && <path d={areaPath} className="dash-trend__area" />}
        <path d={linePath} className="dash-trend__line" />
        {points.map((p, i) => (
          <circle key={p.seq} cx={xAt(i)} cy={yAt(p.pct)} r={4} tabIndex={0} className="dash-trend__dot">
            <title>{`прогон #${p.seq}: ${p.pct}% (из ${p.total})`}</title>
          </circle>
        ))}
      </svg>
      <span className={`dash-trend__end dash-trend__end--${tone}`}>{last.pct}%</span>
    </div>
  );
}

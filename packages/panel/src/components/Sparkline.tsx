/** Один исход теста для спарклайна (по порядку прогонов, старые → новые). */
export type SparkOutcome = "pass" | "fail" | "skip";

const COLOR: Record<SparkOutcome, string> = {
  pass: "var(--c-ok)",
  fail: "var(--c-err)",
  skip: "var(--c-muted)",
};

/**
 * Простой SVG-спарклайн: столбики исходов последних прогонов сценария.
 * Без внешних библиотек — просто набор `<rect>`.
 */
export function Sparkline({ outcomes }: { outcomes: SparkOutcome[] }): JSX.Element {
  if (outcomes.length === 0) {
    return <span className="hint">нет истории</span>;
  }
  const barWidth = 5;
  const gap = 2;
  const height = 20;
  const width = outcomes.length * (barWidth + gap) - gap;

  return (
    <svg width={width} height={height} className="sparkline" role="img">
      {outcomes.map((o, i) => (
        <rect
          key={i}
          x={i * (barWidth + gap)}
          y={o === "skip" ? height / 2 - 2 : 2}
          width={barWidth}
          height={o === "skip" ? 4 : height - 4}
          rx={1.5}
          fill={COLOR[o]}
        />
      ))}
    </svg>
  );
}

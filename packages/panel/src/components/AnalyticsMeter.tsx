/**
 * Универсальный горизонтальный метр (доля/оценка 0..100) — общая деталь
 * «крутых» отчётов раздела «Аналитика»: pass-rate в отчёте прогона и score
 * в флаки-радаре. Один трек + заливка, автоцвет по порогам (как pass-rate
 * в Трендах), либо явный тон под семантику метрики.
 */
export function AnalyticsMeter({
  pct,
  tone = "auto",
  size = "sm",
  caption,
}: {
  /** Доля 0..100 (значения вне диапазона зажимаются). */
  pct: number;
  /**
   * `auto` — выше=лучше (как pass-rate: ≥90 ок, ≥70 предупреждение, иначе плохо);
   * `auto-inverse` — выше=хуже (как flaky-score: ≥60 плохо, ≥30 предупреждение);
   * либо явный тон, не зависящий от величины.
   */
  tone?: "auto" | "auto-inverse" | "ok" | "warn" | "err";
  size?: "sm" | "lg";
  /** Подпись справа от полосы (напр. "42/50 (84%)"). */
  caption?: string;
}): JSX.Element {
  const clamped = Math.max(0, Math.min(100, pct));
  const color =
    tone === "ok"
      ? "var(--c-ok)"
      : tone === "warn"
        ? "var(--c-warn)"
        : tone === "err"
          ? "var(--c-err)"
          : tone === "auto-inverse"
            ? clamped >= 60
              ? "var(--c-err)"
              : clamped >= 30
                ? "var(--c-warn)"
                : "var(--c-ok)"
            : clamped >= 90
              ? "var(--c-ok)"
              : clamped >= 70
                ? "var(--c-warn)"
                : "var(--c-err)";

  return (
    <div className={`an-meter an-meter--${size}`}>
      <div className="an-meter__track">
        <div className="an-meter__fill" style={{ width: `${clamped}%`, background: color }} />
      </div>
      {caption !== undefined && <span className="an-meter__caption">{caption}</span>}
    </div>
  );
}

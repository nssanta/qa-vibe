import type { ReactNode } from "react";

/** Карточка одной метрики дашборда. */
export function StatCard({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "default" | "ok" | "err" | "warn";
}): JSX.Element {
  return (
    <div className="stat-card" data-augmented-ui="tr-clip br-clip border">
      <div className="stat-card__label">{label}</div>
      <div className={`stat-card__value stat-card__value--${tone}`}>{value}</div>
      {hint !== undefined && <div className="stat-card__hint">{hint}</div>}
    </div>
  );
}

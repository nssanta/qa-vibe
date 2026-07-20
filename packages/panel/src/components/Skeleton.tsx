/** Один "шиммер"-блок скелетона заданной ширины/высоты. */
export function SkeletonBlock({ width = "100%", height = 14 }: { width?: string | number; height?: number }): JSX.Element {
  return <div className="skeleton" style={{ width, height }} />;
}

/** Скелетон таблицы: N строк-заглушек. */
export function SkeletonRows({ rows = 5, cols = 5 }: { rows?: number; cols?: number }): JSX.Element {
  return (
    <div className="skeleton-table">
      {Array.from({ length: rows }).map((_, r) => (
        <div className="skeleton-table__row" key={r}>
          {Array.from({ length: cols }).map((_, c) => (
            <SkeletonBlock key={c} width={c === 0 ? "10%" : `${60 + ((r + c) % 3) * 10}%`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Скелетон ряда стат-карточек дашборда. */
export function SkeletonStatCards({ count = 4 }: { count?: number }): JSX.Element {
  return (
    <div className="stat-cards">
      {Array.from({ length: count }).map((_, i) => (
        <div className="stat-card" key={i}>
          <SkeletonBlock width="60%" height={11} />
          <SkeletonBlock width="40%" height={22} />
        </div>
      ))}
    </div>
  );
}

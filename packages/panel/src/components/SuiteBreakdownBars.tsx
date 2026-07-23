import { StackedBar } from "./Bars";
import { pluralizeRu } from "../format";
import type { SuiteBreakdownRow } from "../runStats";

/** Сколько строк набора показываем — дальше сворачиваем в «и ещё N», не растим список бесконечно. */
const MAX_ROWS = 8;

/**
 * Бар-чарт «по наборам»: pass/fail по каждому suite за загруженное окно
 * прогонов. Идентичность набора — ПРЯМАЯ ПОДПИСЬ (имя suite), а не цвет:
 * тема почти монохромная, поэтому цвет здесь несёт статус-смысл (ok/err),
 * как и везде в панели, а не придуманную категориальную раскраску по набору.
 *
 * Flaky-тесты внутри строки учтены как fail (то же решение, что в
 * `classifyStatus` — нестабильный тест не «чистый pass»); переиспользует
 * уже существующий виджет `StackedBar`, а не рисует свой 4-й цвет.
 *
 * @param rows Строки разбивки по набору, отсортированные по убыванию total (см. `suiteBreakdown` в runStats.ts).
 */
export function SuiteBreakdownBars({ rows }: { rows: SuiteBreakdownRow[] }): JSX.Element {
  if (rows.length === 0) {
    return (
      <div className="empty-state dash-suites--empty">
        <div className="empty-state__title">▸ Разбивки пока нет</div>
        <div className="empty-state__hint">Появится, как только завершится хотя бы один прогон.</div>
      </div>
    );
  }

  const shown = rows.slice(0, MAX_ROWS);
  const restCount = rows.length - shown.length;

  return (
    <div className="dash-suites">
      {shown.map((r) => {
        const pct = r.total > 0 ? Math.round((r.passed / r.total) * 100) : 0;
        return (
          <div className="dash-suites__row" key={r.suite}>
            <span className="dash-suites__name" title={r.suite}>
              {r.suite}
            </span>
            <div className="dash-suites__bar">
              <StackedBar passed={r.passed} failed={r.failed + r.flaky} skipped={r.skipped} />
            </div>
            <span className="dash-suites__value hint">
              {pct}% · {r.runsCount} {pluralizeRu(r.runsCount, ["прогон", "прогона", "прогонов"])}
            </span>
          </div>
        );
      })}
      {restCount > 0 && <div className="hint dash-suites__more">и ещё {restCount} наборов</div>}
    </div>
  );
}

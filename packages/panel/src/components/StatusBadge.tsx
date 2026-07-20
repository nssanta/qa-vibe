/** Цветовая раскраска статуса прогона/теста. */
const COLOR_BY_STATUS: Record<string, string> = {
  queued: "var(--c-muted)",
  running: "var(--c-info)",
  passed: "var(--c-ok)",
  expected: "var(--c-ok)",
  failed: "var(--c-err)",
  unexpected: "var(--c-err)",
  error: "var(--c-err)",
  stopped: "var(--c-warn)",
  skipped: "var(--c-muted)",
  flaky: "var(--c-warn)",
  timedOut: "var(--c-err)",
  interrupted: "var(--c-warn)",
};

/** Пояснения статуса для тултипа бейджа (что значит, если не очевидно из названия). */
const STATUS_EXPLANATIONS: Record<string, string> = {
  queued: "Прогон поставлен в очередь, ещё не начался",
  running: "Прогон выполняется прямо сейчас",
  passed: "Все тесты прогона прошли успешно",
  failed: "В прогоне есть упавшие тесты",
  stopped: "Прогон остановлен вручную (кнопка «Стоп») либо осиротел при рестарте control-plane",
  error: "Раннер завершился с фатальной ошибкой — сам процесс, не тесты",
  skipped: "Тест пропущен (skip/условие в коде)",
  flaky: "Тест упал хотя бы раз, но прошёл при повторе",
  timedOut: "Тест превысил лимит времени",
  interrupted: "Тест прерван (например, остановкой прогона)",
  expected: "Тест прошёл как ожидалось (алиас passed из JSON-репортера Playwright)",
  unexpected: "Тест не прошёл (алиас failed из JSON-репортера Playwright)",
};

/**
 * Цветной бейдж статуса. Незнакомые значения статуса (реальные данные
 * раннера иногда не совпадают с задокументированным enum) рендерятся
 * нейтральным цветом — не бросаем исключений на неожиданной строке.
 * Тултип (title) поясняет значение статуса — в т.ч. неочевидные failed/stopped/error.
 */
export function StatusBadge({ status }: { status: string }): JSX.Element {
  const color = COLOR_BY_STATUS[status] ?? "var(--c-muted)";
  const explanation = STATUS_EXPLANATIONS[status] ?? `Статус: ${status}`;
  return (
    <span className="badge" data-status={status} style={{ color }} title={explanation}>
      <span className="badge__dot" aria-hidden="true" />
      {status}
    </span>
  );
}

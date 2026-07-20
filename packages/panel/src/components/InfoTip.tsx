/**
 * Иконка "?" с всплывающей подсказкой по наведению/фокусу.
 * Чистый CSS (:hover/:focus-within), без JS-состояния и без библиотек —
 * доступна и с клавиатуры (tabIndex).
 */
export function InfoTip({ text }: { text: string }): JSX.Element {
  return (
    <span className="info-tip" tabIndex={0}>
      <span className="info-tip__icon">?</span>
      <span className="info-tip__bubble">{text}</span>
    </span>
  );
}

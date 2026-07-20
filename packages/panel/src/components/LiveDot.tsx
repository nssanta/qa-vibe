import { useSecondsSince } from "../hooks";

/**
 * Единый live-индикатор «данные обновляются сами» — в тон HUD-полосе
 * (SYNC / LINK-OK). Ставится в шапку каждого автообновляемого раздела
 * (Прогоны, Каталог, Тренды, HITL, деталка), чтобы нигде не было ощущения
 * «застывшего» экрана, требующего ручного refresh.
 *
 * @param updatedAt Метка времени последнего успешного ответа (мс) или null.
 * @param intervalMs Период автообновления раздела (для подписи «каждые Nс»).
 * @param stalled Данные не приходят (ошибка/недоступность) — гасим пульс.
 */
export function LiveDot({
  updatedAt,
  intervalMs,
  stalled = false,
}: {
  updatedAt: number | null;
  intervalMs?: number;
  stalled?: boolean;
}): JSX.Element {
  const secondsAgo = useSecondsSince(updatedAt);
  const live = !stalled && updatedAt !== null;
  const everySec = intervalMs !== undefined ? Math.round(intervalMs / 1000) : null;

  return (
    <span
      className={`live-dot ${live ? "live-dot--on" : "live-dot--off"}`}
      title={
        live
          ? `Данные обновляются автоматически${everySec !== null ? ` (каждые ${everySec}с)` : ""}`
          : "Автообновление приостановлено — нет свежих данных"
      }
    >
      <span className="live-dot__dot" aria-hidden="true" />
      <span className="live-dot__text">
        {live
          ? secondsAgo !== null
            ? `обновлено ${secondsAgo}с назад`
            : "живое"
          : "нет связи"}
      </span>
    </span>
  );
}

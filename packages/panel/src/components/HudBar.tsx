import { isPhosphorTheme, useSecondsSince, useSelectedEnv, type Theme } from "../hooks";

/**
 * Верхняя HUD-полоса «командного центра»: идентификация системы, текущее
 * окружение, live-индикатор связи с control-plane и время последней синхронизации.
 *
 * В фосфорных темах шапка терминальная («QA.CONTROL … ● LINK-OK»);
 * в строгой тёмной — сдержанная («QA … ONLINE»).
 *
 * @param online   Есть ли свежий успешный ответ control-plane (иначе — OFFLINE).
 * @param updatedAt Метка времени последнего успешного ответа (мс) или null.
 * @param theme    Активная тема (влияет только на подписи/флейвор шапки).
 */
export function HudBar({
  online,
  updatedAt,
  theme,
}: {
  online: boolean;
  updatedAt: number | null;
  theme: Theme;
}): JSX.Element {
  const [env] = useSelectedEnv();
  const secondsAgo = useSecondsSince(updatedAt);
  const phosphor = isPhosphorTheme(theme);

  return (
    <header className="hud-bar">
      <div className="hud-bar__brand">
        {phosphor ? (
          <span className="hud-bar__sys">QA.CONTROL</span>
        ) : (
          <>
            <span className="hud-bar__glyph">◆</span>
            <span className="hud-bar__sys">QA</span>
          </>
        )}
      </div>

      <div className="hud-bar__spacer" />

      <div className="hud-bar__cluster">
        <span className="hud-bar__item">
          <span className="hud-bar__k">ENV</span>
          <span className={`hud-bar__env hud-bar__env--${env}`}>{env}</span>
        </span>
        <span className="hud-bar__item">
          <span className="hud-bar__k">SYNC</span>
          <span className="hud-bar__v">{secondsAgo !== null ? `${secondsAgo}s` : "—"}</span>
        </span>
        <span className={`hud-bar__link ${online ? "hud-bar__link--on" : "hud-bar__link--off"}`}>
          <span className="hud-bar__dot" aria-hidden="true" />
          {phosphor ? (online ? "LINK-OK" : "LINK-ERR") : online ? "ONLINE" : "OFFLINE"}
        </span>
      </div>
    </header>
  );
}

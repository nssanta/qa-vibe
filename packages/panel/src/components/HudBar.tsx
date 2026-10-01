import type { RefObject } from "react";
import {
  isPhosphorTheme,
  useSecondsSince,
  useSelectedEnv,
  useFetch,
  type Theme,
} from "../hooks";
import { getActiveProject } from "../api/projects";
import type { RunsHealth } from "../runStats";
import { IconLogoMark } from "./icons";
import { ProjectSwitcher } from "./ProjectSwitcher";

/** Тултип/aria-подпись ambient-индикатора здоровья прогонов (см. HudHealthDot ниже). */
function healthLabel(health: RunsHealth | null): string {
  if (health === null) return "здоровье прогонов: нет данных";
  return `здоровье прогонов: ${health.passed} из ${health.total} прошли`;
}

/**
 * Ambient-индикатор здоровья тестов — тихая точка рядом с LINK-OK: спокойный
 * зелёный, если все свежие прогоны прошли; янтарный — смешанная картина без
 * явных падений; красный с мягким пульсом — среди свежих прогонов есть
 * падение (см. runsHealth в runStats.ts). Пульс — короткий/деликатный, не
 * мигалка; отключается в @media (prefers-reduced-motion: reduce) (styles.css).
 *
 * @param health Готовая сводка здоровья (см. runsHealth) или null — данных ещё нет.
 */
function HudHealthDot({ health }: { health: RunsHealth | null }): JSX.Element {
  const tone = health?.tone ?? "unknown";
  const label = healthLabel(health);
  return (
    <span
      className={`hud-bar__health hud-bar__health--${tone}`}
      title={label}
      aria-label={label}
    >
      <span className="hud-bar__health-dot" aria-hidden="true" />
    </span>
  );
}

/**
 * Верхняя HUD-полоса «командного центра»: идентификация системы, текущее
 * окружение, live-индикатор связи с control-plane и время последней синхронизации.
 *
 * В фосфорных темах шапка терминальная («QA.CONTROL … ● LINK-OK»);
 * в строгой тёмной — сдержанная («QA … ONLINE»). Марка (IconLogoMark) и
 * приглушённый тег-лайн — общие для обоих вариантов (issue #29, branding
 * polish); тег-лайн первым уходит на узких экранах (styles.css), чтобы не
 * спорить с HUD-кластером и не ломать сборку рейла в горизонтальную ленту
 * на мобилке (см. sidebar-nav.css, брейкпоинт 920px).
 *
 * @param online   Есть ли свежий успешный ответ control-plane (иначе — OFFLINE).
 * @param updatedAt Метка времени последнего успешного ответа (мс) или null.
 * @param theme    Активная тема (влияет только на подписи/флейвор шапки).
 * @param health   Здоровье последних N прогонов (см. runsHealth) — ambient-точка у LINK-OK.
 */
export function HudBar({
  online,
  updatedAt,
  theme,
  health,
  connecting = false,
  menuOpen = false,
  onMenuToggle,
  menuButtonRef,
}: {
  online: boolean;
  updatedAt: number | null;
  theme: Theme;
  health: RunsHealth | null;
  connecting?: boolean;
  menuOpen?: boolean;
  onMenuToggle?: () => void;
  menuButtonRef?: RefObject<HTMLButtonElement>;
}): JSX.Element {
  const [env] = useSelectedEnv();
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const target = activeProjectQuery.data?.target ?? null;
  const secondsAgo = useSecondsSince(updatedAt);
  const phosphor = isPhosphorTheme(theme);

  return (
    <header className="hud-bar">
      <button
        type="button"
        className="mobile-menu-toggle"
        ref={menuButtonRef}
        aria-label={menuOpen ? "Закрыть меню" : "Открыть меню"}
        aria-controls="primary-navigation"
        aria-expanded={menuOpen}
        onClick={onMenuToggle}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          {menuOpen ? (
            <path d="m5 5 10 10M15 5 5 15" />
          ) : (
            <path d="M3 5h14M3 10h14M3 15h14" />
          )}
        </svg>
      </button>
      <a
        className="hud-bar__brand"
        href="#/runs"
        aria-label="QA Vibe — дашборд"
      >
        <span className="hud-bar__mark" aria-hidden="true">
          <IconLogoMark size={16} />
        </span>
        <span className="hud-bar__sys">
          {phosphor ? "QA.CONTROL" : "QA Vibe"}
        </span>
        <span className="hud-bar__tagline">test workspace</span>
      </a>

      <div className="hud-bar__spacer" />

      <div className="hud-bar__cluster">
        <ProjectSwitcher />
        <span className="hud-bar__item">
          <span className="hud-bar__k">{phosphor ? "TARGET" : "Цель"}</span>
          <span
            className={`hud-bar__env hud-bar__env--${target?.riskClass === "live" ? env : "safe"}`}
          >
            {target?.name ?? "—"}
          </span>
        </span>
        <span className="hud-bar__item hud-bar__item--sync">
          <span className="hud-bar__k">SYNC</span>
          <span className="hud-bar__v">
            {secondsAgo !== null ? `${secondsAgo}s` : "—"}
          </span>
        </span>
        <HudHealthDot health={health} />
        <span
          className={`hud-bar__link ${online ? "hud-bar__link--on" : "hud-bar__link--off"}`}
          role="status"
          title={
            connecting
              ? "Подключаемся к control-plane"
              : online
                ? "Control-plane доступен"
                : "Нет связи с control-plane"
          }
        >
          <span className="hud-bar__dot" aria-hidden="true" />
          {connecting
            ? "Подключение…"
            : phosphor
              ? online
                ? "LINK-OK"
                : "LINK-ERR"
              : online
                ? "На связи"
                : "Нет связи"}
        </span>
      </div>
    </header>
  );
}

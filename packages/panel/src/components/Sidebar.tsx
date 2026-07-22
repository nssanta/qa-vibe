import { motion } from "framer-motion";
import { routeToHash, THEME_OPTIONS, type Route, type Theme } from "../hooks";
import { Select } from "./Select";
import {
  IconAccounts,
  IconAnalytics,
  IconCatalog,
  IconDashboard,
  IconGallery,
  IconHelp,
  IconHitl,
  IconPalette,
  IconPlus,
  IconSchedule,
  IconTrends,
} from "./icons";

/** Пункт навигации. Профессиональные названия разделов (без «игрового» пафоса). */
const NAV_ITEMS: {
  route: Route;
  label: string;
  icon: (p: { size?: number }) => JSX.Element;
  hotkey: string;
  tour?: string;
}[] = [
  { route: { name: "dashboard" }, label: "Дашборд", icon: IconDashboard, hotkey: "g d" },
  { route: { name: "create" }, label: "Новый тест", icon: IconPlus, hotkey: "g n", tour: "create-nav" },
  { route: { name: "gallery" }, label: "Галерея", icon: IconGallery, hotkey: "g g" },
  { route: { name: "catalog" }, label: "Каталог", icon: IconCatalog, hotkey: "g c" },
  { route: { name: "analytics" }, label: "Аналитика", icon: IconAnalytics, hotkey: "g y" },
  { route: { name: "trends" }, label: "Тренды", icon: IconTrends, hotkey: "g t" },
  { route: { name: "schedules" }, label: "Расписания", icon: IconSchedule, hotkey: "g s" },
  { route: { name: "accounts" }, label: "Аккаунты", icon: IconAccounts, hotkey: "g a" },
  { route: { name: "hitl" }, label: "HITL", icon: IconHitl, hotkey: "g h" },
  { route: { name: "help" }, label: "Справка", icon: IconHelp, hotkey: "?" },
];

function isActive(route: Route, current: Route): boolean {
  if (route.name === "dashboard") return current.name === "dashboard" || current.name === "run-detail";
  return route.name === current.name;
}

/** Левый навигационный рейл: сдержанный ворд-марк, разделы, селектор темы. */
export function Sidebar({
  route,
  theme,
  onThemeChange,
  onStartTour,
  hitlPending = 0,
}: {
  route: Route;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onStartTour: () => void;
  /** Число ожидающих HITL-запросов — бейдж рисуется только когда > 0. */
  hitlPending?: number;
}): JSX.Element {
  return (
    <aside className="sidebar">
      <span className="sidebar__section">Разделы</span>
      <nav className="sidebar__nav" data-tour="nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.route, route);
          const badge = item.route.name === "hitl" && hitlPending > 0 ? hitlPending : null;
          return (
            <a
              key={item.label}
              href={routeToHash(item.route)}
              className={`nav-tab ${active ? "nav-tab--active" : ""}`}
              title={`Хоткей: ${item.hotkey}`}
              {...(item.tour !== undefined ? { "data-tour": item.tour } : {})}
            >
              {active && (
                <motion.span
                  layoutId="nav-marker"
                  className="nav-tab__marker"
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                />
              )}
              <span className="nav-tab__icon">
                <Icon />
              </span>
              <span className="nav-tab__label">{item.label}</span>
              {badge !== null && (
                <span className="nav-tab__badge" title={`${badge} ожидает ответа`}>
                  {badge}
                </span>
              )}
            </a>
          );
        })}
      </nav>

      <div className="sidebar__footer">
        <div className="sidebar__hotkeys hint">
          <div>r — обновить</div>
          <div>g d/n/c/y/t/s/a/h — переходы</div>
          <div>? — справка</div>
        </div>

        <button type="button" className="sidebar__tour-btn" onClick={onStartTour}>
          ▸ обучение
        </button>

        {/* Компактный переключатель темы — внизу рейла (и на мобилке в свёрнутом меню). */}
        <div className="theme-switch" data-tour="theme" title="Оформление панели">
          <span className="theme-switch__icon" aria-hidden="true">
            <IconPalette size={15} />
          </span>
          <Select
            value={theme}
            onChange={(v) => onThemeChange(v as Theme)}
            options={THEME_OPTIONS}
            ariaLabel="Тема оформления"
            triggerClassName="theme-switch__trigger"
          />
        </div>
      </div>
    </aside>
  );
}

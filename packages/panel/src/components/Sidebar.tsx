import { useState } from "react";
import { motion } from "framer-motion";
import { routeToHash, THEME_OPTIONS, type Route, type Theme } from "../hooks";
import { Select } from "./Select";
import {
  IconAccounts,
  IconAnalytics,
  IconCatalog,
  IconChevron,
  IconDashboard,
  IconGallery,
  IconHelp,
  IconHitl,
  IconPalette,
  IconPlus,
  IconSchedule,
  IconTrends,
} from "./icons";
import "../styles/sidebar-nav.css";

/** Пункт навигации. Профессиональные названия разделов (без «игрового» пафоса). */
type NavItem = {
  route: Route;
  label: string;
  icon: (p: { size?: number }) => JSX.Element;
  hotkey: string;
  tour?: string;
};

const NAV_ITEMS: NavItem[] = [
  {
    route: { name: "dashboard" },
    label: "Дашборд",
    icon: IconDashboard,
    hotkey: "g d",
  },
  {
    route: { name: "create" },
    label: "Новый тест",
    icon: IconPlus,
    hotkey: "g n",
    tour: "create-nav",
  },
  {
    route: { name: "gallery" },
    label: "Галерея",
    icon: IconGallery,
    hotkey: "g g",
  },
  {
    route: { name: "catalog" },
    label: "Каталог",
    icon: IconCatalog,
    hotkey: "g c",
  },
  {
    route: { name: "analytics" },
    label: "Аналитика",
    icon: IconAnalytics,
    hotkey: "g y",
  },
  {
    route: { name: "trends" },
    label: "Тренды",
    icon: IconTrends,
    hotkey: "g t",
  },
  {
    route: { name: "schedules" },
    label: "Расписания",
    icon: IconSchedule,
    hotkey: "g s",
  },
  {
    route: { name: "accounts" },
    label: "Аккаунты",
    icon: IconAccounts,
    hotkey: "g a",
  },
  { route: { name: "hitl" }, label: "HITL", icon: IconHitl, hotkey: "g h" },
  { route: { name: "help" }, label: "Справка", icon: IconHelp, hotkey: "?" },
];

/**
 * Иерархия сайдбара: категории с под-пунктами (дерево с неоновым коннектором).
 * Это ЧИСТО группировка отображения — пункты те же NAV_ITEMS, по имени
 * маршрута; сами маршруты/хоткеи не меняются и не дублируются.
 */
const NAV_GROUPS: { id: string; label: string; routeNames: Route["name"][] }[] =
  [
    { id: "runs", label: "Прогоны", routeNames: ["dashboard"] },
    {
      id: "tests",
      label: "Тесты",
      routeNames: ["create", "gallery", "catalog"],
    },
    {
      id: "analytics",
      label: "Аналитика",
      routeNames: ["analytics", "trends"],
    },
    { id: "automation", label: "Автоматизация", routeNames: ["schedules"] },
    { id: "access", label: "Доступ", routeNames: ["accounts", "hitl"] },
  ];

/** Пункты вне дерева категорий — плоский блок под ним (сейчас только «Справка»). */
const STANDALONE_ROUTE_NAMES: Route["name"][] = ["help"];

function findNavItem(name: Route["name"]): NavItem {
  const item = NAV_ITEMS.find((i) => i.route.name === name);
  if (item === undefined) {
    throw new Error(
      `Sidebar: пункт навигации не найден для маршрута "${name}"`,
    );
  }
  return item;
}

function isActive(route: Route, current: Route): boolean {
  if (route.name === "dashboard")
    return current.name === "dashboard" || current.name === "run-detail";
  return route.name === current.name;
}

/** Ключ localStorage для свёрнутых категорий сайдбара (persist между сессиями). */
const SIDEBAR_COLLAPSE_KEY = "qa-panel-sidebar-collapsed";

function readCollapsedGroups(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

/** Один пункт навигации (лист дерева) — общая разметка для сгруппированных и standalone пунктов. */
function NavLeaf({
  item,
  route,
  hitlPending,
}: {
  item: NavItem;
  route: Route;
  hitlPending: number;
}): JSX.Element {
  const Icon = item.icon;
  const active = isActive(item.route, route);
  const badge =
    item.route.name === "hitl" && hitlPending > 0 ? hitlPending : null;
  return (
    <a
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
}

/** Левый навигационный рейл: сдержанный ворд-марк, разделы-дерево, селектор темы. */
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
  const [collapsedGroups, setCollapsedGroups] =
    useState<Set<string>>(readCollapsedGroups);

  function toggleGroup(id: string): void {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(
          SIDEBAR_COLLAPSE_KEY,
          JSON.stringify([...next]),
        );
      } catch {
        /* localStorage недоступен (приватный режим и т.п.) — просто не персистим */
      }
      return next;
    });
  }

  return (
    <aside className="sidebar">
      <nav className="sidebar__nav sidebar__nav--tree" data-tour="nav">
        {NAV_GROUPS.map((group) => {
          const items = group.routeNames.map(findNavItem);
          const hasActive = items.some((item) => isActive(item.route, route));
          // Категория с активным пунктом никогда не схлопывается — иначе
          // пользователь не увидит, где он находится.
          const collapsed = collapsedGroups.has(group.id) && !hasActive;
          return (
            <div
              className={`nav-group ${hasActive ? "nav-group--active" : ""}`}
              key={group.id}
            >
              <button
                type="button"
                className="nav-group__header"
                onClick={() => toggleGroup(group.id)}
                aria-expanded={!collapsed}
              >
                <span className="nav-group__chevron">
                  <IconChevron size={10} open={!collapsed} />
                </span>
                <span className="nav-group__label">{group.label}</span>
              </button>
              {!collapsed && (
                <div className="nav-group__items">
                  {items.map((item) => (
                    <div className="nav-subitem" key={item.label}>
                      <NavLeaf
                        item={item}
                        route={route}
                        hitlPending={hitlPending}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        <div className="nav-standalone">
          {STANDALONE_ROUTE_NAMES.map(findNavItem).map((item) => (
            <NavLeaf
              key={item.label}
              item={item}
              route={route}
              hitlPending={hitlPending}
            />
          ))}
        </div>
      </nav>

      <div className="sidebar__footer">
        <div className="sidebar__hotkeys hint">
          <div>r — обновить</div>
          <div>g d/n/g/c/y/t/s/a/h — переходы</div>
          <div>? — справка</div>
        </div>

        <button
          type="button"
          className="sidebar__tour-btn"
          onClick={onStartTour}
        >
          ▸ обучение
        </button>

        {/* Компактный переключатель темы — внизу рейла (и на мобилке в свёрнутом меню). */}
        <div
          className="theme-switch"
          data-tour="theme"
          title="Оформление панели"
        >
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

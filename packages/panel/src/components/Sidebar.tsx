import { motion } from "framer-motion";
import {
  openHelpSoon,
  routeToHash,
  THEME_OPTIONS,
  type Route,
  type Theme,
} from "../hooks";
import { Select } from "./Select";
import {
  IconAccounts,
  IconAgent,
  IconAnalytics,
  IconBlueTeam,
  IconCatalog,
  IconDashboard,
  IconGallery,
  IconHelp,
  IconHitl,
  IconPalette,
  IconPlus,
  IconProjects,
  IconRedTeam,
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
    label: "Шаблоны тестов",
    icon: IconGallery,
    hotkey: "g g",
  },
  {
    route: { name: "catalog" },
    label: "Библиотека тестов",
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
    route: { name: "llm" },
    label: "Настройки LLM",
    icon: IconAgent,
    hotkey: "g l",
  },
  {
    route: { name: "accounts" },
    label: "Аккаунты",
    icon: IconAccounts,
    hotkey: "g a",
  },
  {
    route: { name: "projects" },
    label: "Проекты",
    icon: IconProjects,
    hotkey: "g p",
  },
  {
    route: { name: "hitl" },
    label: "Нужен ответ",
    icon: IconHitl,
    hotkey: "g h",
  },
  { route: { name: "help" }, label: "Справка", icon: IconHelp, hotkey: "?" },
];

/**
 * Иерархия сайдбара: категории с под-пунктами (дерево с неоновым коннектором).
 * Это ЧИСТО группировка отображения — пункты те же NAV_ITEMS, по имени
 * маршрута; сами маршруты/хоткеи не меняются и не дублируются.
 * Дерево всегда полностью раскрыто (без сворачивания/шевронов).
 */
const NAV_GROUPS: { id: string; label: string; routeNames: Route["name"][] }[] =
  [
    {
      id: "runs",
      label: "Рабочее пространство",
      routeNames: ["dashboard", "analytics", "trends", "hitl"],
    },
    {
      id: "tests",
      label: "Тестирование",
      routeNames: ["create", "catalog", "gallery", "schedules"],
    },
    {
      id: "access",
      label: "Управление",
      routeNames: ["projects", "accounts", "llm"],
    },
  ];

/** Пункты вне дерева категорий — плоский блок под ним (сейчас только «Справка»). */
const STANDALONE_ROUTE_NAMES: Route["name"][] = ["help"];

/**
 * Будущие фичи — отдельная категория «В РАЗРАБОТКЕ» внизу дерева. Это НЕ
 * маршруты: пункт некликабелен «в пустоту», а ведёт на уже существующую
 * витрину «Что скоро» в Справке (openHelpSoon — подсветит/проскроллит блок).
 * Держим списком-данными: добавить/убрать фичу = одна строка.
 *
 * `tint` — тонкий персональный акцент иконки/бейджа (маппится в CSS по
 * data-tint на var(--...)-токен темы: err→красный, cyan→синий, warn→янтарный);
 * без tint пункт наследует общий оттенок категории (--cat-tint).
 */
type SoonTint = "err" | "cyan" | "warn";

type SoonNavItem = {
  id: string;
  label: string;
  icon: (p: { size?: number }) => JSX.Element;
  tint?: SoonTint;
};

const SOON_NAV_ITEMS: SoonNavItem[] = [
  { id: "red-team", label: "Red team", icon: IconRedTeam, tint: "err" },
  { id: "blue-team", label: "Blue team", icon: IconBlueTeam, tint: "cyan" },
  { id: "load", label: "Нагрузочные тесты", icon: IconTrends, tint: "warn" },
  { id: "agent", label: "Режим агента", icon: IconAgent },
  { id: "multi-actor", label: "Мульти-актёр", icon: IconAccounts },
  { id: "layout", label: "Проверка макетов", icon: IconGallery },
];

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
      title={`${item.label} · ${item.hotkey}`}
      aria-current={active ? "page" : undefined}
      {...(item.tour !== undefined ? { "data-tour": item.tour } : {})}
    >
      {active && (
        <motion.span
          layoutId="nav-marker"
          className="nav-tab__marker"
          transition={{ type: "spring", stiffness: 520, damping: 38 }}
        />
      )}
      <span className="nav-tab__icon" aria-hidden="true">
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

/**
 * Лист «скоро»: та же геометрия, что и NavLeaf, но это не маршрут. Клик не
 * ведёт в пустоту — открывает витрину «Что скоро» в Справке (openHelpSoon),
 * плюс бейдж «СКОРО» и подпись-тултип «в разработке». data-tint задаёт тонкий
 * персональный акцент (карта в sidebar-nav.css).
 */
function SoonLeaf({ item }: { item: SoonNavItem }): JSX.Element {
  const Icon = item.icon;
  return (
    <a
      href={routeToHash({ name: "help" })}
      className="nav-tab nav-soon"
      title={`${item.label} · скоро, в разработке`}
      {...(item.tint !== undefined ? { "data-tint": item.tint } : {})}
      onClick={(e) => {
        e.preventDefault();
        openHelpSoon();
      }}
    >
      <span className="nav-tab__icon nav-soon__icon">
        <Icon />
      </span>
      <span className="nav-tab__label">{item.label}</span>
      <span className="nav-soon__badge" aria-label="в разработке">
        скоро
      </span>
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
  mobileOpen = false,
  onNavigate,
}: {
  route: Route;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onStartTour: () => void;
  /** Число ожидающих HITL-запросов — бейдж рисуется только когда > 0. */
  hitlPending?: number;
  mobileOpen?: boolean;
  onNavigate?: () => void;
}): JSX.Element {
  return (
    <aside
      id="primary-navigation"
      className={`sidebar${mobileOpen ? " sidebar--open" : ""}`}
      aria-label="Навигация"
    >
      <nav
        className="sidebar__nav sidebar__nav--tree"
        data-tour="nav"
        aria-label="Разделы платформы"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) onNavigate?.();
        }}
      >
        {NAV_GROUPS.map((group) => {
          const items = group.routeNames.map(findNavItem);
          const hasActive = items.some((item) => isActive(item.route, route));
          return (
            <div
              className={`nav-group ${hasActive ? "nav-group--active" : ""}`}
              key={group.id}
              /* Категория несёт свой лёгкий цветовой оттенок (--cat-tint,
                 см. карту в sidebar-nav.css) — читается по data-cat. */
              data-cat={group.id}
            >
              <div className="nav-group__header">
                <span className="nav-group__label">{group.label}</span>
              </div>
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
            </div>
          );
        })}

        {/* Категория будущих фич — та же древовидная разметка, свой приглушённый
            оттенок (data-cat="soon"); пункты некликабельны в пустоту, ведут на
            витрину «Что скоро» в Справке. */}
        <details className="nav-group nav-group--soon" data-cat="soon">
          <summary className="nav-group__header nav-roadmap-toggle">
            В разработке <span aria-hidden="true">6</span>
          </summary>
          <div className="nav-group__items">
            {SOON_NAV_ITEMS.map((item) => (
              <div className="nav-subitem" key={item.id}>
                <SoonLeaf item={item} />
              </div>
            ))}
          </div>
        </details>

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
          <div>g + буква — раздел</div>
          <div>? — справка</div>
        </div>

        <button
          type="button"
          className="sidebar__tour-btn"
          onClick={onStartTour}
        >
          <IconHelp size={15} /> Короткий обзор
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

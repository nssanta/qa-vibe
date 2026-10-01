import { useEffect, useRef, useState } from "react";

// ── useFetch: опрос API с поддержкой AbortController и polling ──────────────

/** Результат useFetch. */
export interface UseFetchResult<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  /** Время последнего успешного ответа (для индикатора «обновлено N сек назад»). */
  updatedAt: number | null;
  refresh: () => void;
}

/**
 * Универсальный хук опроса API.
 *
 * Особенности:
 *  - каждый цикл получает свой `AbortSignal` (передаётся в fetcher) и отменяет
 *    предыдущий незавершённый запрос при размонтировании/смене deps/новом тике;
 *  - ошибка НЕ затирает последние успешные данные — панель не должна "мигать"
 *    пустотой при кратковременной недоступности control-plane;
 *  - `intervalMs` не задан/0 — разовый запрос без автообновления;
 *  - подписывается на глобальную шину обновления (см. `emitGlobalRefresh`),
 *    чтобы хоткей `r` мог обновить активный раздел.
 *
 * @param fetcher Асинхронная функция получения данных, принимает AbortSignal.
 * @param options intervalMs — интервал опроса; deps — доп. зависимости перезапуска.
 */
export function useFetch<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  options?: { intervalMs?: number; deps?: unknown[] },
): UseFetchResult<T> {
  const intervalMs = options?.intervalMs;
  const deps = options?.deps ?? [];

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | null = null;
    let latestRequest = 0;
    let inFlight = false;
    setLoading(true);

    const run = async (clearData = false): Promise<void> => {
      controller?.abort();
      const request = ++latestRequest;
      const currentController = new AbortController();
      controller = currentController;
      inFlight = true;
      if (clearData) {
        setData(null);
        setError(null);
        setUpdatedAt(null);
        setLoading(true);
      }
      try {
        const result = await fetcherRef.current(currentController.signal);
        if (!cancelled && request === latestRequest) {
          setData(result);
          setError(null);
          setUpdatedAt(Date.now());
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!cancelled && request === latestRequest) setError(err);
      } finally {
        if (!cancelled && request === latestRequest) {
          inFlight = false;
          setLoading(false);
        }
      }
    };

    void run();
    const unsubscribe = onGlobalRefresh((clearData) => void run(clearData));

    let id: ReturnType<typeof setInterval> | undefined;
    if (intervalMs) {
      // A slow healthy endpoint must be allowed to finish. Only an explicit
      // refresh or project change supersedes work already in flight.
      id = setInterval(() => {
        if (!inFlight) void run();
      }, intervalMs);
    }

    return () => {
      cancelled = true;
      controller?.abort();
      unsubscribe();
      if (id !== undefined) clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, tick, ...deps]);

  return {
    data,
    error,
    loading,
    updatedAt,
    refresh: () => setTick((t) => t + 1),
  };
}

/** Глобальная шина «обновить активный раздел» — используется хоткеем `r`. */
const refreshListeners = new Set<(clearData: boolean) => void>();

function onGlobalRefresh(cb: (clearData: boolean) => void): () => void {
  refreshListeners.add(cb);
  return () => refreshListeners.delete(cb);
}

/** Вызвать обновление всех активных useFetch-подписчиков (текущий раздел). */
export function emitGlobalRefresh(options?: { clearData?: boolean }): void {
  for (const cb of refreshListeners) cb(options?.clearData === true);
}

// ── Закрытие оверлея по Escape ──────────────────────────────────────────────

/**
 * Единый механизм «Escape закрывает оверлей» для модалок панели: пока оверлей
 * открыт (`active`), на `window` висит слушатель `keydown` (фаза bubble),
 * который по Escape вызывает `onClose`. Слушатель ставится ТОЛЬКО пока
 * `active === true` и снимается при закрытии/размонтировании — никаких
 * постоянных глобальных побочных эффектов.
 *
 * Выпадашка `Select` гасит свой Escape в фазе capture со `stopPropagation`,
 * поэтому Escape над открытым списком внутри модалки закрывает именно список, а
 * не саму модалку (см. Select.tsx). `ConfirmModal` исторически реализует Escape
 * сам (рядом с фокус-трапом) — его не трогаем.
 *
 * @param active Открыт ли оверлей (слушатель активен только когда true).
 * @param onClose Колбэк закрытия — вызывается по нажатию Escape.
 */
export function useEscapeToClose(active: boolean, onClose: () => void): void {
  // Держим свежий колбэк в ref, чтобы не переподписываться на каждый рендер
  // (частая смена идентичности onClose не должна дёргать addEventListener).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}

// ── Hash-роутинг ──────────────────────────────────────────────────────────────

/** Маршруты панели. */
export type Route =
  | { name: "dashboard" }
  | { name: "run-detail"; seq: number }
  | { name: "catalog" }
  | { name: "trends" }
  | { name: "hitl" }
  | { name: "help" }
  | { name: "accounts" }
  | { name: "analytics" }
  | { name: "schedules" }
  | { name: "llm" }
  /** Управление проектами и их целями (сайт + креды). */
  | { name: "projects" }
  /** Галерея готовых тест-заготовок («взять как свой»). */
  | { name: "gallery" }
  /** Мастер создания теста с ИИ. `editId` задан — режим правки custom-сценария. */
  | { name: "create"; editId?: string };

// ── Переход в каталог с предзаполненным поиском ────────────────────────────────
//
// Из деталки прогона («Открыть в Каталоге →») нужно попасть в каталог и сразу
// отфильтровать по id сценария. Поиск каталога — локальный стейт секции, не URL,
// поэтому «намерение поиска» кладём в sessionStorage, а CatalogSection забирает
// его один раз при монтировании (см. takeCatalogSearchIntent).

const CATALOG_SEARCH_KEY = "qa-catalog-search-intent";

/** Открыть каталог с предзаполненным поисковым запросом (напр. id сценария). */
export function openCatalogWithSearch(query: string): void {
  try {
    window.sessionStorage.setItem(CATALOG_SEARCH_KEY, query);
  } catch {
    /* sessionStorage может быть недоступен — тогда просто откроем каталог без фильтра */
  }
  window.location.hash = "#/catalog";
}

/** Забрать (и очистить) отложенный поисковый запрос для каталога. */
export function takeCatalogSearchIntent(): string {
  try {
    const v = window.sessionStorage.getItem(CATALOG_SEARCH_KEY);
    if (v !== null) window.sessionStorage.removeItem(CATALOG_SEARCH_KEY);
    return v ?? "";
  } catch {
    return "";
  }
}

// ── Предзаполнение целевой папки при создании теста из «Моих папок» ─────────
//
// Кнопка «+ тест» в шапке конкретной папки (см. CatalogFolderBoard) должна
// привести к тому, что только что созданный тест сразу окажется в этой
// папке — но само создание живёт в CreateSection (отдельный экран/маршрут),
// а выбор папки — состояние доски каталога. По тому же паттерну, что и
// поиск каталога выше, кладём «намерение» в sessionStorage перед переходом
// и один раз забираем его в CreateSection сразу при монтировании (см.
// takeCatalogCreateFolderIntent) — так что даже если пользователь уйдёт со
// страницы создания, не сохранив тест, намерение не «протухнет» и не
// прилипнет по ошибке к следующему созданию.

const CATALOG_CREATE_FOLDER_KEY = "qa-catalog-create-folder-intent";

/** Папка-цель, отложенная перед переходом в мастер создания теста. */
export interface CatalogCreateFolderIntent {
  groupId: string;
  groupName: string;
}

/** Запомнить папку-цель перед переходом в мастер создания (см. CatalogFolderBoard). */
export function setCatalogCreateFolderIntent(
  groupId: string,
  groupName: string,
): void {
  try {
    window.sessionStorage.setItem(
      CATALOG_CREATE_FOLDER_KEY,
      JSON.stringify({ groupId, groupName }),
    );
  } catch {
    /* sessionStorage может быть недоступен — тогда тест просто попадёт в «Без папки» */
  }
}

/** Забрать (и очистить) отложенную папку-цель — вызывается CreateSection при монтировании. */
export function takeCatalogCreateFolderIntent(): CatalogCreateFolderIntent | null {
  try {
    const raw = window.sessionStorage.getItem(CATALOG_CREATE_FOLDER_KEY);
    if (raw === null) return null;
    window.sessionStorage.removeItem(CATALOG_CREATE_FOLDER_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as CatalogCreateFolderIntent).groupId === "string" &&
      typeof (parsed as CatalogCreateFolderIntent).groupName === "string"
    ) {
      return parsed as CatalogCreateFolderIntent;
    }
    return null;
  } catch {
    return null;
  }
}

// ── Переход к витрине «Что скоро» в Справке ────────────────────────────────────
//
// Пункты «В РАЗРАБОТКЕ» в сайдбаре (будущие фичи) — не маршруты, а ведут на уже
// существующую витрину «Что скоро» в HelpSection: клик открывает Справку и
// подсвечивает/прокручивает к этому блоку (не «переход в пустоту»). Намерение
// кладём в sessionStorage (переживает смену hash), а HelpSection забирает его
// один раз при монтировании — тот же паттерн, что и у поиска каталога выше.

const HELP_SOON_INTENT_KEY = "qa-help-soon-intent";

/** Открыть Справку и навести фокус на витрину «Что скоро». */
export function openHelpSoon(): void {
  try {
    window.sessionStorage.setItem(HELP_SOON_INTENT_KEY, "1");
  } catch {
    /* sessionStorage может быть недоступен — просто откроем Справку без фокуса */
  }
  // Если мы уже на Справке, смены hash не будет и секция не перемонтируется —
  // шлём событие вручную, чтобы она среагировала (навела фокус) на месте.
  const onHelp = /^#\/?help\b/.test(window.location.hash);
  window.location.hash = routeToHash({ name: "help" });
  if (onHelp) window.dispatchEvent(new Event("qa:help-soon"));
}

/** Забрать (и очистить) намерение «показать витрину Скоро» при монтировании Справки. */
export function takeHelpSoonIntent(): boolean {
  try {
    const v = window.sessionStorage.getItem(HELP_SOON_INTENT_KEY);
    if (v !== null) window.sessionStorage.removeItem(HELP_SOON_INTENT_KEY);
    return v !== null;
  } catch {
    return false;
  }
}

function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, "").replace(/^\/+/, "");
  const parts = path.split("/").filter(Boolean);

  if (parts[0] === "runs" && parts[1] !== undefined) {
    const seq = Number(parts[1]);
    if (Number.isFinite(seq)) return { name: "run-detail", seq };
  }
  if (parts[0] === "catalog") return { name: "catalog" };
  if (parts[0] === "trends") return { name: "trends" };
  if (parts[0] === "hitl") return { name: "hitl" };
  if (parts[0] === "help") return { name: "help" };
  if (parts[0] === "accounts") return { name: "accounts" };
  if (parts[0] === "analytics") return { name: "analytics" };
  if (parts[0] === "schedules") return { name: "schedules" };
  if (parts[0] === "llm") return { name: "llm" };
  if (parts[0] === "projects") return { name: "projects" };
  if (parts[0] === "gallery") return { name: "gallery" };
  if (parts[0] === "create") {
    return parts[1] !== undefined
      ? { name: "create", editId: decodeURIComponent(parts[1]) }
      : { name: "create" };
  }
  return { name: "dashboard" };
}

/** Собрать хеш-ссылку из маршрута. */
export function routeToHash(route: Route): string {
  switch (route.name) {
    case "dashboard":
      return "#/runs";
    case "run-detail":
      return `#/runs/${route.seq}`;
    case "catalog":
      return "#/catalog";
    case "trends":
      return "#/trends";
    case "hitl":
      return "#/hitl";
    case "help":
      return "#/help";
    case "accounts":
      return "#/accounts";
    case "analytics":
      return "#/analytics";
    case "schedules":
      return "#/schedules";
    case "llm":
      return "#/llm";
    case "projects":
      return "#/projects";
    case "gallery":
      return "#/gallery";
    case "create":
      return route.editId !== undefined
        ? `#/create/${encodeURIComponent(route.editId)}`
        : "#/create";
  }
}

/** Лёгкий hash-роутинг без внешних библиотек. */
export function useHashRoute(): [Route, (route: Route) => void] {
  const [route, setRoute] = useState<Route>(() =>
    parseHash(window.location.hash),
  );

  useEffect(() => {
    const onHashChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = (next: Route): void => {
    window.location.hash = routeToHash(next);
  };

  return [route, navigate];
}

// ── Тема (пресеты), persist в localStorage ───────────────────────────────────
//
// Арт-дирекция «Фосфор» (см. styles.css): семейство фосфорных пресетов + строгая
// тёмная. Любые прежние значения (cyberpunk-*, dark/light и пр.) мигрируются
// к phosphor-green — дефолтной теме.

/** Пресет темы. */
export type Theme =
  | "phosphor-green"
  | "phosphor-amber"
  | "phosphor-cyan"
  | "phosphor-white"
  | "phosphor-violet"
  | "phosphor-gold"
  | "classic-dark";

/** Список пресетов с подписями для селектора в сайдбаре. */
export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "classic-dark", label: "Тёмная · Studio" },
  { value: "phosphor-green", label: "Фосфор — зелёный" },
  { value: "phosphor-amber", label: "Фосфор — янтарный" },
  { value: "phosphor-cyan", label: "Фосфор — ледяной" },
  { value: "phosphor-white", label: "Фосфор — белый" },
  { value: "phosphor-violet", label: "Фосфор — сиреневый" },
  { value: "phosphor-gold", label: "Золотая" },
];

const THEME_STORAGE_KEY = "qa-panel-theme";
const VALID_THEMES: readonly Theme[] = THEME_OPTIONS.map((o) => o.value);

/** Тема из фосфорного семейства (для условного показа терминальных микроэлементов). */
export function isPhosphorTheme(theme: Theme): boolean {
  return theme.startsWith("phosphor");
}

function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (
      stored !== null &&
      (VALID_THEMES as readonly string[]).includes(stored)
    ) {
      return stored as Theme;
    }
  } catch {
    // Storage can be unavailable in private/embedded browser contexts.
  }
  return "classic-dark";
}

/** Preserve an existing choice; new workspaces start with the quiet Studio theme. */
export function useTheme(): [Theme, (next: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(readStoredTheme);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // The current session can still change themes without persistent storage.
    }
  }, [theme]);

  return [theme, setTheme];
}

// ── Плотность списка «Мои папки» (комфортный/компактный), persist в localStorage ─
//
// В отличие от env/аккаунта выше — потребитель ровно один (CatalogFolderBoard),
// поэтому без pub/sub-шины: обычный persist по образцу useTheme.

/** Плотность строк списка тестов в «Моих папках». */
export type CatalogDensity = "comfortable" | "compact";

const CATALOG_DENSITY_KEY = "qa-catalog-density";

function readStoredCatalogDensity(): CatalogDensity {
  return window.localStorage.getItem(CATALOG_DENSITY_KEY) === "compact"
    ? "compact"
    : "comfortable";
}

/** Хук плотности строк «Моих папок»: читает/пишет localStorage (см. useTheme). */
export function useCatalogDensity(): [
  CatalogDensity,
  (next: CatalogDensity) => void,
] {
  const [density, setDensity] = useState<CatalogDensity>(
    readStoredCatalogDensity,
  );

  useEffect(() => {
    window.localStorage.setItem(CATALOG_DENSITY_KEY, density);
  }, [density]);

  return [density, setDensity];
}

// ── Глобальный выбор окружения (env) — общий для всей панели ────────────────
//
// Виден в сайдбаре (всегда, на любой странице) и используется формой запуска
// на дашборде и точечными "▶ Запустить" в каталоге — чтобы не переспрашивать
// env на каждом действии. Persist в localStorage; синхронизация между
// одновременно смонтированными потребителями — через pub/sub-шину (тот же
// паттерн, что у ToastHost), а не просто localStorage+useState на каждого
// потребителя (иначе смена env в одном месте не долетала бы до другого без
// перемонтирования).

const ENV_STORAGE_KEY = "qa-panel-env";

function readStoredEnv(): string {
  const stored = window.localStorage.getItem(ENV_STORAGE_KEY);
  return stored !== null && stored.trim() !== "" ? stored : "dev";
}

let globalEnv: string = readStoredEnv();
const envListeners = new Set<(env: string) => void>();

function setGlobalEnv(next: string): void {
  globalEnv = next;
  window.localStorage.setItem(ENV_STORAGE_KEY, next);
  for (const l of envListeners) l(next);
}

/** Хук глобального выбора окружения по умолчанию (см. пояснение блока выше). */
export function useSelectedEnv(): [string, (env: string) => void] {
  const [env, setEnv] = useState<string>(globalEnv);

  useEffect(() => {
    envListeners.add(setEnv);
    return () => {
      envListeners.delete(setEnv);
    };
  }, []);

  return [env, setGlobalEnv];
}

// ── Глобальный выбор аккаунта (accountId) — общий для всей панели ────────────
//
// По тому же паттерну, что и выбор env выше: persist в localStorage, синхронизация
// между смонтированными потребителями через pub/sub-шину. Значение — строка
// accountId (пусто = аккаунт не выбран / гость).

const ACCOUNT_STORAGE_KEY = "qa-panel-account";
const SESSION_STORAGE_KEY = "qa-panel-session";

function readStoredSession(): string {
  return window.localStorage.getItem(SESSION_STORAGE_KEY) ?? "";
}

let globalSession: string = readStoredSession();
const sessionListeners = new Set<(session: string) => void>();

function setGlobalSession(next: string): void {
  globalSession = next;
  window.localStorage.setItem(SESSION_STORAGE_KEY, next);
  for (const l of sessionListeners) l(next);
}

function readStoredAccount(): string {
  return window.localStorage.getItem(ACCOUNT_STORAGE_KEY) ?? "";
}

let globalAccount: string = readStoredAccount();
const accountListeners = new Set<(account: string) => void>();

function setGlobalAccount(next: string): void {
  if (next !== globalAccount) setGlobalSession("");
  globalAccount = next;
  window.localStorage.setItem(ACCOUNT_STORAGE_KEY, next);
  for (const l of accountListeners) l(next);
}

/** Хук глобального выбора аккаунта по умолчанию (см. пояснение блока выше). */
export function useSelectedAccount(): [string, (account: string) => void] {
  const [account, setAccount] = useState<string>(globalAccount);

  useEffect(() => {
    accountListeners.add(setAccount);
    return () => {
      accountListeners.delete(setAccount);
    };
  }, []);

  return [account, setGlobalAccount];
}

/**
 * Глобальный выбор именованной сессии выбранного аккаунта.
 *
 * Пустая строка означает серверный автовыбор основной/последней живой сессии.
 * При смене аккаунта значение сбрасывается, чтобы имя сессии одного аккаунта
 * не было случайно отправлено для другого.
 */
export function useSelectedSession(): [string, (session: string) => void] {
  const [session, setSession] = useState<string>(globalSession);

  useEffect(() => {
    sessionListeners.add(setSession);
    return () => {
      sessionListeners.delete(setSession);
    };
  }, []);

  return [session, setGlobalSession];
}

// ── Хоткеи ────────────────────────────────────────────────────────────────────

/** Проверить, что фокус сейчас не в текстовом поле ввода (чтобы не мешать вводу). */
function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  );
}

/**
 * Глобальные хоткеи панели:
 *  - `r` — обновить активный раздел (emitGlobalRefresh);
 *  - `g` + `d`/`r` — перейти на дашборд (прогоны);
 *  - `g` + `n` — мастер «Новый тест»;
 *  - `g` + `c` — перейти в каталог;
 *  - `g` + `y` — перейти в аналитику;
 *  - `g` + `t` — перейти в тренды;
 *  - `g` + `s` — перейти в расписания;
 *  - `g` + `a` — перейти в аккаунты;
 *  - `g` + `p` — перейти в проекты;
 *  - `g` + `h` — перейти в HITL.
 *
 * @param navigate Функция навигации (из useHashRoute).
 */
export function useHotkeys(navigate: (route: Route) => void): void {
  const awaitingG = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey)
        return;

      if (awaitingG.current) {
        awaitingG.current = false;
        clearTimeout(timeoutRef.current);
        switch (e.key) {
          case "d":
          case "r":
            navigate({ name: "dashboard" });
            break;
          case "c":
            navigate({ name: "catalog" });
            break;
          case "n":
            navigate({ name: "create" });
            break;
          case "g":
            navigate({ name: "gallery" });
            break;
          case "y":
            navigate({ name: "analytics" });
            break;
          case "t":
            navigate({ name: "trends" });
            break;
          case "s":
            navigate({ name: "schedules" });
            break;
          case "l":
            navigate({ name: "llm" });
            break;
          case "a":
            navigate({ name: "accounts" });
            break;
          case "p":
            navigate({ name: "projects" });
            break;
          case "h":
            navigate({ name: "hitl" });
            break;
        }
        return;
      }

      if (e.key === "g") {
        awaitingG.current = true;
        timeoutRef.current = setTimeout(() => {
          awaitingG.current = false;
        }, 800);
        return;
      }

      if (e.key === "r") {
        emitGlobalRefresh();
        return;
      }

      // «?» (Shift+/) — открыть Справку. Не мешает g-переходам и обновлению.
      if (e.key === "?") {
        navigate({ name: "help" });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearTimeout(timeoutRef.current);
    };
  }, [navigate]);
}

// ── «Обновлено N сек назад» ───────────────────────────────────────────────────

/** Тикающий счётчик секунд с момента `since` (для индикатора свежести данных). */
export function useSecondsSince(since: number | null): number | null {
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (since === null) return;
    const id = setInterval(() => forceTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [since]);

  if (since === null) return null;
  return Math.max(0, Math.round((Date.now() - since) / 1000));
}

// ── Подсветка новых строк (живая деталка прогона) ────────────────────────────

/**
 * Отследить индексы, добавленные в конец растущего списка с последнего рендера,
 * и держать их "новыми" ttlMs миллисекунд (для подсветки свежих строк
 * perTest, которые прилетают по ходу выполнения прогона).
 *
 * @param length Текущая длина списка.
 * @param resetKey Ключ сброса базовой линии (напр. seq прогона) — при его
 *   смене хук не подсвечивает уже имеющиеся элементы как "новые", а просто
 *   переустанавливает базовую длину.
 * @param ttlMs Сколько миллисекунд индекс считается "новым".
 */
export function useGrowthHighlight(
  length: number,
  resetKey: unknown,
  ttlMs = 4000,
): Set<number> {
  const prevLenRef = useRef<number | null>(null);
  const prevKeyRef = useRef<unknown>(resetKey);
  const [highlighted, setHighlighted] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (prevKeyRef.current !== resetKey) {
      prevKeyRef.current = resetKey;
      prevLenRef.current = null;
      setHighlighted(new Set());
    }

    const prevLen = prevLenRef.current;
    prevLenRef.current = length;
    if (prevLen === null || length <= prevLen) return;

    const added = new Set<number>();
    for (let i = prevLen; i < length; i++) added.add(i);
    setHighlighted(added);

    const timer = setTimeout(() => setHighlighted(new Set()), ttlMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [length, resetKey, ttlMs]);

  return highlighted;
}

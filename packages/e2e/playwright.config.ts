import {
  defineConfig,
  devices,
  type Project,
  type PlaywrightTestOptions,
  type PlaywrightWorkerOptions,
} from "@playwright/test";
import { urls, storageState, flags, timeouts } from "./src/config";
import { browserLaunchOptions } from "./src/browserLaunch";
import { customStorageState } from "./src/customSession";

type BrowserProject = Project<PlaywrightTestOptions, PlaywrightWorkerOptions>;
const customOnly = process.env.QA_CUSTOM_ONLY === "1";

/**
 * Спеки, которые НЕ должны исполняться в гостевых web-проектах:
 *  - каталог tests/web/auth — авторизованные спеки (проект web-auth, свой storageState);
 *  - каталог tests/web/custom — кастомные сценарии конструктора: у них отдельный
 *    проект `custom-auth`, гоняющий их под захваченной сессией (или гостем в фолбэке).
 *
 * Исключение custom из гостевых проектов важно для live-режима: там
 * collapseToLiveStage (см. runner.ts) срезает флаг `--project`, поэтому спека
 * должна резолвиться РОВНО в один проект (custom-auth) по testDir, а не
 * задваиваться ещё и на web-guest.
 */
const WEB_TEST_IGNORE = ["**/auth/**", "**/custom/**"];

/**
 * storageState для проекта `web-auth` (обычные авторизованные веб-тесты).
 *
 * Мульти-аккаунт: если раннер control-plane материализовал storageState
 * КОНКРЕТНОГО аккаунта из vault (файл на диске, путь передан через
 * `QA_AUTH_STORAGE_STATE`) — используем его; иначе — обычная захваченная
 * сессия единственного QA-аккаунта (`storageState.user`, как раньше).
 * Только продуктовые тесты используют этот фолбэк: generic custom-сценарии
 * получают явно выбранный snapshot или пустое состояние (см. customSession).
 *
 * @returns Путь к storageState для проекта web-auth.
 */
function authStorageState(): string {
  const forced = (process.env.QA_AUTH_STORAGE_STATE ?? "").trim();
  return forced !== "" ? forced : storageState.user;
}

/**
 * Матрица платформ (ярус A нашей матрицы тестирования).
 *
 * Базовые проекты (гоняются всегда): web-guest / web-auth / admin — Chromium,
 * telegram — мобильная эмуляция на Chromium. Chromium покрывает Chrome и
 * Яндекс.Браузер (оба на Blink).
 *
 * Расширенные платформы включаются переменной QA_PLATFORMS (csv или `all`):
 *   firefox, webkit (≈Safari), mobile-chrome (Android), mobile-safari (iOS).
 * Так локальный быстрый прогон остаётся быстрым, а полная матрица — одним флагом
 * (раннер control-plane передаёт её для ежедневных прогонов).
 */
function extraPlatforms(): Set<string> {
  const raw = (process.env.QA_PLATFORMS ?? "").trim();
  if (raw === "") return new Set();
  if (raw === "all")
    return new Set(["firefox", "webkit", "mobile-chrome", "mobile-safari"]);
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/** Допустимые значения `QA_BROWSER_ENGINE` (движки, которые умеет Playwright). */
const BROWSER_ENGINES = ["chromium", "firefox", "webkit"] as const;
type BrowserEngineName = (typeof BROWSER_ENGINES)[number];

/** Дескриптор устройства из реестра `devices` пакета `@playwright/test`. */
type DeviceDescriptor = (typeof devices)[keyof typeof devices];

/**
 * Провалидировать и привести `QA_BROWSER_ENGINE`.
 *
 * @param raw Триммленное значение env (пусто — движок не переопределяется).
 * @returns Имя движка либо `undefined`, если переменная не задана.
 * @throws Error При значении вне `chromium|firefox|webkit`.
 */
function resolveBrowserEngine(raw: string): BrowserEngineName | undefined {
  if (raw === "") return undefined;
  if ((BROWSER_ENGINES as readonly string[]).includes(raw)) {
    return raw as BrowserEngineName;
  }
  throw new Error(
    `Неизвестный QA_BROWSER_ENGINE='${raw}'. Допустимые значения: ${BROWSER_ENGINES.join(", ")}.`,
  );
}

/**
 * Найти дескриптор устройства по имени в реестре `devices` (типы Playwright
 * описывают его как объект с фиксированными литеральными ключами, без
 * индекс-сигнатуры, — поэтому обращение по runtime-строке требует явного
 * приведения; сам `devices` при этом не копируется и не мутируется).
 *
 * @param name Имя устройства (например "iPhone 15", "Pixel 7").
 * @returns Дескриптор устройства либо `undefined`, если имя не найдено.
 */
function lookupDevice(name: string): DeviceDescriptor | undefined {
  const registry = devices as unknown as Record<
    string,
    DeviceDescriptor | undefined
  >;
  return registry[name];
}

/**
 * Базовый `use`-фрагмент браузера для "веб"-проектов матрицы (web-guest/
 * web-auth/custom-auth/tiers/admin) — фундамент под движок/канал/устройство
 * (issue #31, "engine foundation"). Ничего не задано в env → результат
 * идентичен прежнему хардкоду `devices["Desktop Chrome"]` (поведение по
 * умолчанию не меняется).
 *
 *  - `QA_BROWSER_ENGINE` (chromium|firefox|webkit, дефолт chromium) —
 *    переопределяет `use.browserName`. Не задан — движок берётся из
 *    `defaultBrowserType` дескриптора устройства (Desktop Chrome либо
 *    QA_DEVICE), как и раньше — так `QA_DEVICE` без явного движка сохраняет
 *    свой "родной" движок (напр. iPhone 15 → webkit).
 *  - `QA_BROWSER_CHANNEL` — канал chromium (`chrome`/`msedge`/…) → `use.channel`,
 *    когда задан. Имеет смысл только при движке chromium; за осмысленность
 *    комбинации с другим движком отвечает вызывающий (см. TASK #31 в докстринге
 *    вызова) — сама функция не валидирует пару engine/channel.
 *  - `QA_DEVICE` — имя дескриптора из `devices` (@playwright/test), например
 *    "iPhone 15"/"Pixel 7": подмешивает viewport/UA/touch/deviceScaleFactor
 *    (и, если `QA_BROWSER_ENGINE` не задан явно, "родной" движок устройства).
 *    Неизвестное имя — явный throw (fail fast), не тихий игнор.
 *
 * telegram-проект и extra-platform-проекты (QA_PLATFORMS, см. extraPlatforms())
 * этот фрагмент НЕ используют — у них уже свой явный движок/устройство под
 * конкретную задачу (мобильная эмуляция Telegram / кросс-браузерная матрица),
 * см. buildProjects() ниже.
 *
 * @returns `use`-фрагмент, готовый к спреду в `Project.use`.
 * @throws Error При невалидном `QA_BROWSER_ENGINE` либо неизвестном `QA_DEVICE`.
 */
function browserMatrixUse(): BrowserProject["use"] {
  const engine = resolveBrowserEngine(
    (process.env.QA_BROWSER_ENGINE ?? "").trim(),
  );
  const channel = (process.env.QA_BROWSER_CHANNEL ?? "").trim();
  const deviceName = (process.env.QA_DEVICE ?? "").trim();

  let device: DeviceDescriptor | undefined;
  if (deviceName !== "") {
    device = lookupDevice(deviceName);
    if (device === undefined) {
      throw new Error(
        `Неизвестное устройство QA_DEVICE='${deviceName}'. Ожидается имя ` +
          `дескриптора из 'devices' пакета @playwright/test (например ` +
          `"iPhone 15", "Pixel 7").`,
      );
    }
  }

  return {
    ...devices["Desktop Chrome"],
    ...(device ?? {}),
    ...(engine !== undefined ? { browserName: engine } : {}),
    ...(channel !== "" ? { channel } : {}),
  };
}

function buildProjects(): BrowserProject[] {
  const extras = extraPlatforms();
  // Базовый `use`-фрагмент движка/канала/устройства (issue #31, фундамент) —
  // общий для "веб"-проектов ниже (web-guest/web-auth/custom-auth/tiers/admin).
  // Считаем один раз: он детерминирован (чистая функция env) и переиспользуется
  // 8 проектами, а при невалидном значении падает сразу одной ошибкой, а не 8.
  const baseUse = browserMatrixUse();
  const projects: BrowserProject[] = [
    {
      name: "web-guest",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    },
    {
      name: "web-auth",
      testDir: "./tests/web/auth",
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: authStorageState(),
      },
    },
    {
      // Generic-сценарии: только явно выбранная сессия или пустой контекст.
      // Продуктовые .auth/user.json и guest.json сюда не подмешиваются.
      name: "custom-auth",
      testDir: "./tests/web/custom",
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: customStorageState(),
      },
    },
    // Один проект на платный тариф: гоняют общую матрицу tests/tiers,
    // самоскипаются, если global-setup не смог засеять/внедрить сессию этого
    // тарифа (см. requireTier() в fixtures/web.ts). metadata.tier — то, по
    // чему спек узнаёт, каким тарифом он сейчас исполняется (projectTier()).
    {
      name: "web-free",
      testDir: "./tests/tiers",
      metadata: { tier: "free" },
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: storageState.tiers.free,
      },
    },
    {
      name: "web-air",
      testDir: "./tests/tiers",
      metadata: { tier: "air" },
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: storageState.tiers.air,
      },
    },
    {
      name: "web-plus",
      testDir: "./tests/tiers",
      metadata: { tier: "plus" },
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: storageState.tiers.plus,
      },
    },
    {
      name: "web-pro",
      testDir: "./tests/tiers",
      metadata: { tier: "pro" },
      use: {
        ...baseUse,
        baseURL: urls.web,
        storageState: storageState.tiers.pro,
      },
    },
    {
      name: "admin",
      testDir: "./tests/admin",
      use: {
        ...baseUse,
        baseURL: urls.admin,
        storageState: storageState.admin,
      },
    },
    {
      // Pixel 5 = мобильная эмуляция на Chromium (единый движок в базовом наборе).
      name: "telegram",
      testDir: "./tests/telegram",
      use: {
        ...devices["Pixel 5"],
        baseURL: urls.telegram,
        storageState: storageState.guest,
      },
    },
  ];

  if (extras.has("firefox")) {
    projects.push({
      name: "web-guest-firefox",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...devices["Desktop Firefox"],
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    });
  }
  if (extras.has("webkit")) {
    projects.push({
      name: "web-guest-webkit",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...devices["Desktop Safari"],
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    });
  }
  if (extras.has("mobile-chrome")) {
    projects.push({
      name: "web-guest-mobile-chrome",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...devices["Pixel 7"],
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    });
  }
  if (extras.has("mobile-safari")) {
    projects.push({
      name: "web-guest-mobile-safari",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...devices["iPhone 14"],
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    });
  }
  // A Chromium executable must never be passed to Firefox/WebKit matrix jobs.
  // The override belongs to the selected primary engine (including QA_DEVICE).
  const primaryEngine =
    baseUse?.browserName ?? baseUse?.defaultBrowserType ?? "chromium";
  const selectedProjects = customOnly
    ? projects.filter((project) => project.name === "custom-auth")
    : projects;
  return selectedProjects.map((project) => ({
    ...project,
    use: {
      ...project.use,
      launchOptions:
        (project.use?.browserName ??
          project.use?.defaultBrowserType ??
          "chromium") === primaryEngine
          ? browserLaunchOptions()
          : {},
    },
  }));
}

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: flags.ci,
  retries: flags.ci ? 2 : 0,
  workers: flags.ci ? 2 : undefined,
  // 90с (дефолт): тесты с реальной отправкой в LLM (dev-стенд) не укладываются
  // в 45с; waitForAskResponse ждёт до 60с — глобальный бюджет должен быть
  // больше. Значения вынесены в config.timeouts (env QA_TIMEOUT_*), дефолты
  // равны прежним литералам — поведение по умолчанию не меняется.
  timeout: timeouts.test,
  expect: { timeout: timeouts.expect },
  reporter: flags.ci
    ? [["github"], ["html", { open: "never" }], ["list"]]
    : [["list"], ["html", { open: "never" }]],
  // Generic runs must not bootstrap product guests, log in, or seed tier users.
  ...(customOnly ? {} : { globalSetup: "./src/global-setup.ts" }),
  use: {
    launchOptions: browserLaunchOptions(),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "on",
    actionTimeout: timeouts.action,
    navigationTimeout: timeouts.navigation,
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
  },
  // Тесты с тегом @quarantine исключаются из прогона по умолчанию; вернуть их
  // можно флагом QA_INCLUDE_QUARANTINE=1 (для точечной перепроверки).
  grepInvert:
    process.env.QA_INCLUDE_QUARANTINE === "1" ? undefined : /@quarantine/,
  projects: buildProjects(),
});

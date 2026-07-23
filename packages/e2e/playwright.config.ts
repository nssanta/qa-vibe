import { readFileSync } from "node:fs";
import { defineConfig, devices, type Project } from "@playwright/test";
import { urls, storageState, flags, timeouts } from "./src/config";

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
 * Проверяет, есть ли захваченный ПОЛНЫЙ storageState пользователя (куки +
 * localStorage). Такой файл создаёт `auth:capture` реальным UI-логином; непустой
 * `origins` — признак настоящей авторизованной сессии (см. src/global-setup.ts).
 *
 * @returns true, если `.auth/user.json` содержит непустой `origins`.
 */
function hasCapturedUserState(): boolean {
  try {
    const parsed = JSON.parse(readFileSync(storageState.user, "utf8")) as {
      origins?: unknown[];
    };
    return Array.isArray(parsed.origins) && parsed.origins.length > 0;
  } catch {
    return false;
  }
}

/**
 * storageState для проекта `web-auth` (обычные авторизованные веб-тесты).
 *
 * Мульти-аккаунт: если раннер control-plane материализовал storageState
 * КОНКРЕТНОГО аккаунта из vault (файл на диске, путь передан через
 * `QA_AUTH_STORAGE_STATE`) — используем его; иначе — обычная захваченная
 * сессия единственного QA-аккаунта (`storageState.user`, как раньше). Тот же
 * паттерн, что `customStorageState()` ниже для `custom-auth`/
 * `QA_CUSTOM_STORAGE_STATE` — не путать одно с другим, у проектов разное
 * назначение (обычные тесты vs. кастомные сценарии конструктора).
 *
 * @returns Путь к storageState для проекта web-auth.
 */
function authStorageState(): string {
  const forced = (process.env.QA_AUTH_STORAGE_STATE ?? "").trim();
  return forced !== "" ? forced : storageState.user;
}

/**
 * storageState для проекта `custom-auth` (кастомные сценарии конструктора).
 *
 * Источник решения — раннер control-plane: он прокидывает выбранный путь через
 * `QA_CUSTOM_STORAGE_STATE` (авторизованная сессия, если захвачена; иначе гость).
 * Для ручного запуска (переменная не задана) — фолбэк: захваченная сессия, если
 * она есть, иначе гость. Ошибку «нет файла» не кидаем никогда: гостевой
 * `guest.json` всегда создаётся global-setup.
 *
 * @returns Путь к storageState для проекта custom-auth.
 */
function customStorageState(): string {
  const forced = (process.env.QA_CUSTOM_STORAGE_STATE ?? "").trim();
  if (forced !== "") return forced;
  return hasCapturedUserState() ? storageState.user : storageState.guest;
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

function buildProjects(): Project[] {
  const extras = extraPlatforms();
  const projects: Project[] = [
    {
      name: "web-guest",
      testDir: "./tests/web",
      testIgnore: WEB_TEST_IGNORE,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: storageState.guest,
      },
    },
    {
      name: "web-auth",
      testDir: "./tests/web/auth",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: authStorageState(),
      },
    },
    {
      // Кастомные сценарии конструктора: тот же веб-фронт, но под захваченной
      // авторизованной сессией (storageState — см. customStorageState), чтобы
      // бот отвечал под логином, а не упирался в дневной лимит гостя. Фолбэк на
      // гостя, если сессии нет. Запускается раннером при scenarios=["custom.*"].
      name: "custom-auth",
      testDir: "./tests/web/custom",
      use: {
        ...devices["Desktop Chrome"],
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
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: storageState.tiers.free,
      },
    },
    {
      name: "web-air",
      testDir: "./tests/tiers",
      metadata: { tier: "air" },
      use: {
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: storageState.tiers.air,
      },
    },
    {
      name: "web-plus",
      testDir: "./tests/tiers",
      metadata: { tier: "plus" },
      use: {
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: storageState.tiers.plus,
      },
    },
    {
      name: "web-pro",
      testDir: "./tests/tiers",
      metadata: { tier: "pro" },
      use: {
        ...devices["Desktop Chrome"],
        baseURL: urls.web,
        storageState: storageState.tiers.pro,
      },
    },
    {
      name: "admin",
      testDir: "./tests/admin",
      use: {
        ...devices["Desktop Chrome"],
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
  return projects;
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
  globalSetup: "./src/global-setup.ts",
  use: {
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

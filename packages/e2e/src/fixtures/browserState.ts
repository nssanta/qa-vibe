import type { Page } from "@playwright/test";

/**
 * Управление состоянием браузера через env — для мульти-аккаунт/разведочных
 * прогонов, где раннер control-plane хочет прогнать один и тот же сценарий с
 * разными cookie/UA/viewport, не заводя под каждую комбинацию отдельный
 * Playwright-проект.
 *
 * ВАЖНО (ограничение Playwright): часть опций `BrowserContext` — `locale` и
 * `timezoneId` — фиксируются ТОЛЬКО в момент `browser.newContext()` и не
 * имеют рантайм-API для смены постфактум ни на `Page`, ни на `BrowserContext`.
 * Shared runtimeBrowserUse applies locale, timezone, UA and offline mode at
 * context creation for every engine; contextConfigured=true avoids duplicate
 * CDP overrides and misleading warnings in that supported config/fixture pair.
 * К моменту вызова `applyBrowserStateEnv` контекст уже создан фикстурой
 * `context`/`page`, поэтому эти два параметра здесь только ЛОГИРУЮТСЯ (не
 * применяются) — задавать их нужно на уровне `playwright.config.ts` →
 * `projects[].use.locale`/`timezoneId` (там же, где сейчас захардкожены
 * `ru-RU`/`Europe/Moscow` в глобальном `use`).
 *
 * Остальное применяется к уже созданным `context`/`page` напрямую:
 *  - `QA_BROWSER_CLEAR_COOKIES=1` → `context.clearCookies()`;
 *  - `QA_BROWSER_CLEAR_CACHE=1` → CDP `Network.clearBrowserCache` (см.
 *    RunBrowserState.clearCache в control-plane — раньше сериализовался в
 *    QA_BROWSER_CLEAR_CACHE, но здесь не читался: тумблер «очистить кэш» был
 *    молчаливым no-op, см. issue #5). CDP-only — работает ТОЛЬКО в Chromium,
 *    в Firefox/WebKit пропускается с предупреждением (не роняет тест);
 *  - `QA_BROWSER_VIEWPORT="1280x800"` → `page.setViewportSize()`;
 *  - `QA_BROWSER_USER_AGENT` → CDP `Network.setUserAgentOverride` (тот же
 *    приём, что `../fixtures/screencast.ts` использует для стрима кадров) —
 *    работает ТОЛЬКО в Chromium, в Firefox/WebKit тихо пропускается (в CDP
 *    протоколе нет);
 *  - `QA_BROWSER_NETWORK` → CDP `Network.emulateNetworkConditions` (троттлинг
 *    сети). Значения: пресеты `offline`/`slow-3g`/`fast-3g` (повторяют DevTools)
 *    либо JSON `{"downloadKbps":..,"uploadKbps":..,"latencyMs":..}` (кастом).
 *    Тоже только Chromium; в других движках тихо пропускается. Не задано —
 *    без троттла (поведение прогона не меняется).
 */

/**
 * Условия эмуляции сети для CDP `Network.emulateNetworkConditions`.
 * `downloadThroughput`/`uploadThroughput` — байты/с (`0` при offline);
 * `latency` — мс.
 */
export interface NetworkConditions {
  offline: boolean;
  latency: number;
  downloadThroughput: number;
  uploadThroughput: number;
}

/** Разобранная конфигурация состояния браузера (см. `resolveBrowserStateEnv`). */
export interface BrowserStateEnv {
  /** `QA_BROWSER_CLEAR_COOKIES=1` — очистить куки контекста перед тестом. */
  clearCookies: boolean;
  /**
   * `QA_BROWSER_CLEAR_CACHE=1` — очистить HTTP-кэш браузера перед тестом
   * (CDP `Network.clearBrowserCache`, только chromium — см. докстринг модуля).
   */
  clearCache: boolean;
  /** `QA_BROWSER_USER_AGENT` — строка UA для CDP-оверрайда (пусто — не применять). */
  userAgent: string;
  /** `QA_BROWSER_LOCALE` — см. ограничение в докстринге модуля (не применяется отсюда). */
  locale: string;
  /** `QA_BROWSER_TIMEZONE` — см. ограничение в докстринге модуля (не применяется отсюда). */
  timezone: string;
  /** `QA_BROWSER_VIEWPORT="WIDTHxHEIGHT"` — распарсенный размер (`null`, если не задан/невалиден). */
  viewport: { width: number; height: number } | null;
  /** `true`, если `QA_BROWSER_VIEWPORT` задан, но не распознан форматом `WIDTHxHEIGHT`. */
  viewportInvalid: boolean;
  /** `QA_BROWSER_NETWORK` — условия троттлинга сети (`null` — без троттла). */
  network: NetworkConditions | null;
  /** `true`, если `QA_BROWSER_NETWORK` задан, но не распознан. */
  networkInvalid: boolean;
}

/**
 * Разбирает значение `QA_BROWSER_NETWORK` в условия CDP-троттлинга.
 *
 * Пресеты повторяют предопределённые профили DevTools/Puppeteer (Slow/Fast 3G).
 * Кастом — JSON `{downloadKbps,uploadKbps,latencyMs}` (килобиты/с и мс);
 * скорости переводятся в байты/с. Нераспознанное значение → `null` (вызывающий
 * ставит `networkInvalid`).
 *
 * @param raw Значение env (уже без окружающих пробелов).
 * @returns Условия сети или `null`, если значение пустое/невалидное.
 */
export function parseNetworkProfile(raw: string): NetworkConditions | null {
  if (raw === "") return null;
  if (raw === "offline") {
    return {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    };
  }
  if (raw === "slow-3g") {
    // Puppeteer PredefinedNetworkConditions «Slow 3G».
    const kb = Math.round(((500 * 1000) / 8) * 0.8);
    return {
      offline: false,
      latency: 2000,
      downloadThroughput: kb,
      uploadThroughput: kb,
    };
  }
  if (raw === "fast-3g") {
    // Puppeteer PredefinedNetworkConditions «Fast 3G».
    return {
      offline: false,
      latency: Math.round(150 * 3.75),
      downloadThroughput: Math.round(((1.6 * 1000 * 1000) / 8) * 0.9),
      uploadThroughput: Math.round(((750 * 1000) / 8) * 0.9),
    };
  }
  if (raw.startsWith("{")) {
    try {
      const o = JSON.parse(raw) as Record<string, unknown>;
      const down = Number(o.downloadKbps);
      const up = Number(o.uploadKbps);
      const lat = Number(o.latencyMs);
      if ([down, up, lat].every((n) => Number.isFinite(n) && n >= 0)) {
        return {
          offline: false,
          latency: lat,
          // Килобиты/с → байты/с.
          downloadThroughput: Math.round((down * 1000) / 8),
          uploadThroughput: Math.round((up * 1000) / 8),
        };
      }
    } catch {
      // Невалидный JSON → null ниже.
    }
  }
  return null;
}

/**
 * Прочитать конфигурацию состояния браузера из env (по умолчанию `process.env`).
 *
 * @param env Словарь переменных окружения.
 * @returns Разобранная конфигурация (см. `BrowserStateEnv`).
 */
export function resolveBrowserStateEnv(
  env: NodeJS.ProcessEnv = process.env,
): BrowserStateEnv {
  const rawViewport = (env.QA_BROWSER_VIEWPORT ?? "").trim();
  const match = /^(\d+)x(\d+)$/.exec(rawViewport);
  const rawNetwork = (env.QA_BROWSER_NETWORK ?? "").trim();
  const network = parseNetworkProfile(rawNetwork);
  return {
    clearCookies: (env.QA_BROWSER_CLEAR_COOKIES ?? "").trim() === "1",
    clearCache: (env.QA_BROWSER_CLEAR_CACHE ?? "").trim() === "1",
    userAgent: (env.QA_BROWSER_USER_AGENT ?? "").trim(),
    locale: (env.QA_BROWSER_LOCALE ?? "").trim(),
    timezone: (env.QA_BROWSER_TIMEZONE ?? "").trim(),
    viewport: match
      ? { width: Number(match[1]), height: Number(match[2]) }
      : null,
    viewportInvalid: rawViewport !== "" && match === null,
    network,
    networkInvalid: rawNetwork !== "" && network === null,
  };
}

/**
 * Применить состояние браузера, заданное env, к уже созданным `context`/`page`.
 *
 * Вызывать из оверрайда `page` в `web.ts`, ДО того,
 * как страница отдаётся тесту (симметрично `withScreencast`, см. контракт
 * `./screencast.ts`) — тест не должен платить за эту функцию ничего, если ни
 * одна из `QA_BROWSER_*` не задана (все проверки — дешёвые сравнения строк).
 *
 * @param page Страница текущего теста (уже созданная фикстурой).
 * @param browserName Имя браузера проекта (гварда CDP-оверрайда UA — только chromium).
 * @param env Конфигурация состояния (по умолчанию читается из `process.env`).
 * @param contextConfigured Whether runtimeBrowserUse already applied context-only settings.
 */
export async function applyBrowserStateEnv(
  page: Page,
  browserName: string,
  env: BrowserStateEnv = resolveBrowserStateEnv(),
  contextConfigured = false,
): Promise<void> {
  const notes: string[] = [];

  if (env.clearCookies) {
    await page.context().clearCookies();
  }

  if (env.clearCache) {
    if (browserName === "chromium") {
      try {
        const client = await page.context().newCDPSession(page);
        await client.send("Network.clearBrowserCache");
        // Явный detach не нужен: это одноразовая команда (в отличие от
        // UA/network-оверрайдов ниже, которые живут вместе с сессией) — сессию
        // закроет сам Playwright при завершении контекста/страницы.
      } catch {
        // Страница/контекст уже недоступны — не роняем тест из-за неприоритетной настройки среды.
      }
    } else {
      notes.push(
        `QA_BROWSER_CLEAR_CACHE=1 задан, но очистка кэша через CDP доступна только в chromium (сейчас: ${browserName})`,
      );
    }
  }

  if (env.viewportInvalid) {
    notes.push(
      'QA_BROWSER_VIEWPORT не распознан — ожидался формат "WIDTHxHEIGHT" (например "1280x800")',
    );
  } else if (env.viewport) {
    await page.setViewportSize(env.viewport);
  }

  if (env.userAgent !== "" && !contextConfigured) {
    if (browserName === "chromium") {
      try {
        const client = await page.context().newCDPSession(page);
        await client.send("Network.setUserAgentOverride", {
          userAgent: env.userAgent,
        });
        // Сессию НЕ отсоединяем: оверрайд Network-домена привязан к её жизни
        // (тот же нюанс CDP, из-за которого screencast.ts держит клиент живым
        // весь тест) — detach сразу после send рискует откатить оверрайд.
      } catch {
        // Страница/контекст уже недоступны — не роняем тест из-за неприоритетной настройки среды.
      }
    } else {
      notes.push(
        `QA_BROWSER_USER_AGENT задан, но CDP-оверрайд доступен только в chromium (сейчас: ${browserName})`,
      );
    }
  }

  if (env.networkInvalid) {
    notes.push(
      'QA_BROWSER_NETWORK не распознан — ожидались offline|slow-3g|fast-3g либо JSON {"downloadKbps":..,"uploadKbps":..,"latencyMs":..}',
    );
  } else if (env.network && !(contextConfigured && env.network.offline)) {
    if (browserName === "chromium") {
      try {
        const client = await page.context().newCDPSession(page);
        await client.send("Network.emulateNetworkConditions", env.network);
        // Сессию НЕ отсоединяем — оверрайд Network-домена живёт вместе с ней
        // (тот же нюанс CDP, что и у UA-оверрайда выше / screencast.ts).
      } catch {
        // Страница/контекст уже недоступны — не роняем тест из-за настройки среды.
      }
    } else {
      notes.push(
        `QA_BROWSER_NETWORK задан, но эмуляция сети доступна только в chromium (сейчас: ${browserName})`,
      );
    }
  }

  if (env.locale !== "" && !contextConfigured) {
    notes.push(
      `QA_BROWSER_LOCALE="${env.locale}" НЕ применён — locale фиксируется при создании контекста; задавать через playwright.config.ts (projects[].use.locale)`,
    );
  }
  if (env.timezone !== "" && !contextConfigured) {
    notes.push(
      `QA_BROWSER_TIMEZONE="${env.timezone}" НЕ применён — timezoneId фиксируется при создании контекста; задавать через playwright.config.ts (projects[].use.timezoneId)`,
    );
  }

  if (notes.length > 0) {
    console.log(`[browserState]\n  ${notes.join("\n  ")}`);
  }
}

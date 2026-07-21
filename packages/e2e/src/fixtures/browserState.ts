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
 * К моменту вызова `applyBrowserStateEnv` контекст уже создан фикстурой
 * `context`/`page`, поэтому эти два параметра здесь только ЛОГИРУЮТСЯ (не
 * применяются) — задавать их нужно на уровне `playwright.config.ts` →
 * `projects[].use.locale`/`timezoneId` (там же, где сейчас захардкожены
 * `ru-RU`/`Europe/Moscow` в глобальном `use`).
 *
 * Остальное применяется к уже созданным `context`/`page` напрямую:
 *  - `QA_BROWSER_CLEAR_COOKIES=1` → `context.clearCookies()`;
 *  - `QA_BROWSER_VIEWPORT="1280x800"` → `page.setViewportSize()`;
 *  - `QA_BROWSER_USER_AGENT` → CDP `Network.setUserAgentOverride` (тот же
 *    приём, что `../fixtures/screencast.ts` использует для стрима кадров) —
 *    работает ТОЛЬКО в Chromium, в Firefox/WebKit тихо пропускается (в CDP
 *    протоколе нет).
 */

/** Разобранная конфигурация состояния браузера (см. `resolveBrowserStateEnv`). */
export interface BrowserStateEnv {
  /** `QA_BROWSER_CLEAR_COOKIES=1` — очистить куки контекста перед тестом. */
  clearCookies: boolean;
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
  return {
    clearCookies: (env.QA_BROWSER_CLEAR_COOKIES ?? "").trim() === "1",
    userAgent: (env.QA_BROWSER_USER_AGENT ?? "").trim(),
    locale: (env.QA_BROWSER_LOCALE ?? "").trim(),
    timezone: (env.QA_BROWSER_TIMEZONE ?? "").trim(),
    viewport: match
      ? { width: Number(match[1]), height: Number(match[2]) }
      : null,
    viewportInvalid: rawViewport !== "" && match === null,
  };
}

/**
 * Применить состояние браузера, заданное env, к уже созданным `context`/`page`.
 *
 * Вызывать из оверрайда `page` в `web.ts`/`admin.ts`/`telegram.ts`, ДО того,
 * как страница отдаётся тесту (симметрично `withScreencast`, см. контракт
 * `./screencast.ts`) — тест не должен платить за эту функцию ничего, если ни
 * одна из `QA_BROWSER_*` не задана (все проверки — дешёвые сравнения строк).
 *
 * @param page Страница текущего теста (уже созданная фикстурой).
 * @param browserName Имя браузера проекта (гварда CDP-оверрайда UA — только chromium).
 * @param env Конфигурация состояния (по умолчанию читается из `process.env`).
 */
export async function applyBrowserStateEnv(
  page: Page,
  browserName: string,
  env: BrowserStateEnv = resolveBrowserStateEnv(),
): Promise<void> {
  const notes: string[] = [];

  if (env.clearCookies) {
    await page.context().clearCookies();
  }

  if (env.viewportInvalid) {
    notes.push(
      'QA_BROWSER_VIEWPORT не распознан — ожидался формат "WIDTHxHEIGHT" (например "1280x800")',
    );
  } else if (env.viewport) {
    await page.setViewportSize(env.viewport);
  }

  if (env.userAgent !== "") {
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

  if (env.locale !== "") {
    notes.push(
      `QA_BROWSER_LOCALE="${env.locale}" НЕ применён — locale фиксируется при создании контекста; задавать через playwright.config.ts (projects[].use.locale)`,
    );
  }
  if (env.timezone !== "") {
    notes.push(
      `QA_BROWSER_TIMEZONE="${env.timezone}" НЕ применён — timezoneId фиксируется при создании контекста; задавать через playwright.config.ts (projects[].use.timezoneId)`,
    );
  }

  if (notes.length > 0) {
    console.log(`[browserState]\n  ${notes.join("\n  ")}`);
  }
}

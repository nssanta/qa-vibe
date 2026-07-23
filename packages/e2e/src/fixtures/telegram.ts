import type { Page } from "@playwright/test";
import { blockAnalytics } from "../net";
import { buildFakeLaunch, telegramStubScript } from "../telegram/launch";
import { test as base, expect, withScreencast } from "./screencast";
import { applyBrowserStateEnv } from "./browserState";
import { withObserver } from "./observe";

interface TmaFixture {
  /** Navigate to a Mini App route with fabricated launch params so the app boots. */
  goto: (path?: string) => Promise<void>;
}

/**
 * Фикстура Telegram Mini App. Подставляет заглушку window.Telegram.WebApp и
 * добавляет tgWebAppData launch-параметры в hash URL, чтобы приложение
 * считало себя запущенным внутри Telegram и рендерило свой landing вместо
 * редиректа на t.me/<bot>.
 *
 * Оверрайд `page` ниже, помимо подготовки страницы (blockAnalytics, стаб
 * Telegram WebApp), применяет состояние браузера из env (`QA_BROWSER_*`, см.
 * `./browserState`), цепляет live CDP screencast (`./screencast`) и захват
 * консоли/сети/SSE для наблюдаемости (`./observe`) ПЕРЕД тем, как отдать
 * страницу тесту (`withScreencast`/`withObserver`) — все три no-op вне своих
 * env-флагов; см. контракт вверху `./screencast`.
 */
export const test = base.extend<{ tma: TmaFixture }>({
  page: async ({ page, browserName }, use, testInfo) => {
    await applyBrowserStateEnv(page, browserName);
    await blockAnalytics(page);
    const launch = buildFakeLaunch();
    await page.addInitScript(telegramStubScript(launch));
    await withScreencast(page, browserName, (p) =>
      withObserver(p, testInfo, use),
    );
  },
  tma: async ({ page, baseURL }, use) => {
    const launch = buildFakeLaunch();
    const fixture: TmaFixture = {
      goto: async (path = "/telegram") => {
        const url = new URL(path, baseURL ?? undefined);
        url.hash = launch.hash;
        await gotoWithRetry(page, url.toString());
      },
    };
    await use(fixture);
  },
});

export { expect };

async function gotoWithRetry(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

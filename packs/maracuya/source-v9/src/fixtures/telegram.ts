import { test as base, expect, type Page } from '@playwright/test';
import { blockAnalytics } from '../net';
import { buildFakeLaunch, telegramStubScript } from '../telegram/launch';

interface TmaFixture {
  /** Navigate to a Mini App route with fabricated launch params so the app boots. */
  goto: (path?: string) => Promise<void>;
}

/**
 * Telegram Mini App fixture. Plants a window.Telegram.WebApp stub and appends
 * tgWebAppData launch params to the URL hash so the app treats itself as running
 * inside Telegram and renders its landing UI instead of redirecting to t.me/<bot>.
 */
export const test = base.extend<{ tma: TmaFixture }>({
  page: async ({ page }, use) => {
    await blockAnalytics(page);
    const launch = buildFakeLaunch();
    await page.addInitScript(telegramStubScript(launch));
    await use(page);
  },
  tma: async ({ page, baseURL }, use) => {
    const launch = buildFakeLaunch();
    const fixture: TmaFixture = {
      goto: async (path = '/telegram') => {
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
  await page.goto(url, { waitUntil: 'domcontentloaded' });
}

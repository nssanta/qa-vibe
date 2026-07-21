import { blockAnalytics } from "../net";
import { capabilities } from "../capabilities";
import { test as base, expect, withScreencast } from "./screencast";
import { applyBrowserStateEnv } from "./browserState";

/**
 * Фикстура веб-тестов. Блокирует аналитику на каждой странице. Проект
 * `web-auth` использует authenticated storage state; вызывай
 * `requireUserAuth()` в начале теста, чтобы самоскипнуться, если global-setup
 * не создал настоящую пользовательскую сессию.
 *
 * Оверрайд `page` ниже, помимо подготовки страницы (cookie-consent,
 * blockAnalytics), применяет состояние браузера из env (`QA_BROWSER_*`, см.
 * `./browserState`) и цепляет live CDP screencast (`./screencast`) ПЕРЕД тем,
 * как отдать страницу тесту (`withScreencast`) — оба no-op вне своих env-флагов.
 * Тесты, которые берут страницу не отсюда (например, `browser.newPage()` в
 * `beforeAll`, см. `file-in-chat.spec.ts`), ни то, ни другое не получают —
 * осознанное ограничение, см. контракт вверху `./screencast`.
 */
export const test = base.extend({
  page: async ({ page, browserName }, use) => {
    await applyBrowserStateEnv(page, browserName);
    // Pre-accept the cookie-consent banner: it mounts with variable delay and its
    // overlay intercepts clicks, so dismissing it by click is inherently racy.
    await page.addInitScript(() =>
      localStorage.setItem("cookieConsentAccepted", "true"),
    );
    await blockAnalytics(page);
    await withScreencast(page, browserName, use);
  },
});

export { expect };

/** Skip the current test unless global-setup established an authenticated user session. */
export function requireUserAuth(): void {
  test.skip(
    !capabilities().userAuth,
    "no authenticated user session — set E2E_ACCESS_TOKEN or E2E_CODE_STRATEGY to run the authed web tier",
  );
}

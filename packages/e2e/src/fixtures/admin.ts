import { blockAnalytics } from "../net";
import { auth } from "../config";
import { capabilities } from "../capabilities";
import { test as base, expect, withScreencast } from "./screencast";

/**
 * Фикстура админских тестов. Admin-приложение держит access-токен в памяти, а
 * refresh-токен — в sessionStorage["adminRefreshToken"]; при загрузке дёргает
 * POST /admin/refresh. Если задан E2E_ADMIN_TOKEN, сеет этот ключ в
 * sessionStorage, чтобы приложение могло получить access-токен и дойти до
 * дашборда.
 *
 * Оверрайд `page` ниже, помимо подготовки страницы (blockAnalytics, сид
 * refresh-токена), цепляет live CDP screencast (`./screencast`) ПЕРЕД тем, как
 * отдать страницу тесту (`withScreencast`) — no-op вне `QA_LIVE=1`/Chromium;
 * см. контракт вверху `./screencast`.
 */
export const test = base.extend({
  page: async ({ page, browserName }, use) => {
    await blockAnalytics(page);
    if (auth.adminToken) {
      await page.addInitScript((token) => {
        try {
          window.sessionStorage.setItem("adminRefreshToken", token);
        } catch {
          /* sessionStorage unavailable before navigation — ignore */
        }
      }, auth.adminToken);
    }
    await withScreencast(page, browserName, use);
  },
});

export { expect };

/** Skip the current test unless an admin refresh token is available. */
export function requireAdminAuth(): void {
  test.skip(
    !capabilities().adminAuth,
    "no admin session — set E2E_ADMIN_TOKEN (a valid admin refresh token) to run the authed admin tier",
  );
}

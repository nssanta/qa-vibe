import { test, expect, requireUserAuth } from '../../../src/fixtures/authedWeb';
import { WebApp } from '../../../src/selectors/web';

/**
 * Baseline authenticated-user checks. The generic user is logged in once per
 * worker via a real Grafana-code UI login (see fixtures/authedWeb); each test
 * opens the chat on that authenticated session. Auth is asserted via the SPA's
 * own persisted userStore (what actually gates the UI), not an injected cookie.
 */
test.describe('web · авторизованный пользователь', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('сессия определяется как пользователь, не гость', async ({ page }) => {
    const role = await page.evaluate(() => {
      try {
        return (JSON.parse(localStorage.getItem('userStore') ?? '{}') as { state?: { user?: { role?: string } } })
          .state?.user?.role ?? null;
      } catch {
        return null;
      }
    });
    expect(role, 'an authenticated session must resolve to a user').toBeTruthy();
    expect(role, 'authenticated session should not be a guest').not.toBe('guest');
  });

  test('чат авторизованного пользователя скрывает CTA гостевого входа', async ({ page }) => {
    const app = new WebApp(page);
    await expect(app.loginCta()).toHaveCount(0);
  });

  test('вкладка настроек открывается для авторизованного пользователя', async ({ page }) => {
    const app = new WebApp(page);
    await app.robustGoto('/chat?tab=settings');
    await app.acceptCookies();
    await expect(page).toHaveURL(/tab=settings/);
    await expect(page.locator('body')).not.toBeEmpty();
  });
});

import { test, expect, requireTierAuth, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { TIER_EXPECTATIONS } from '../../src/tiers';
import { apiGet } from '../../src/inPageApi';

/**
 * API-level tier assertions. The tier account is logged in once per worker (see
 * fixtures/tier); each test just opens the chat on that authenticated session and
 * checks it: that the account is really on its tier and is not a guest — the
 * precondition the gating specs rely on. The session cookie is httpOnly and lives
 * only in the browser (see inPageApi), so API calls go through the page.
 */
test.describe('tier · права доступа (API)', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('авторизованный аккаунт сообщает ожидаемый план', async ({ page }) => {
    const tier = projectTier();
    const res = await apiGet<{ plan?: string }>(page, `${urls.api}/payments/user/subscription`);
    expect(res.ok, `GET /payments/user/subscription → ${res.status}`).toBeTruthy();
    expect(
      res.json?.plan,
      `the ${tier} account must be provisioned on the ${tier} plan (assign it in the admin panel)`,
    ).toBe(TIER_EXPECTATIONS[tier].plan);
  });

  test('сессия резолвится в реального (негостевого) пользователя', async ({ page }) => {
    // The SPA's own auth state (persisted userStore) is what gates the UI; assert
    // it resolved to an authenticated, non-guest user.
    const role = await page.evaluate(() => {
      try {
        return (JSON.parse(localStorage.getItem('userStore') ?? '{}') as { state?: { user?: { role?: string } } })
          .state?.user?.role ?? null;
      } catch {
        return null;
      }
    });
    expect(role, 'a tier session must resolve to a user').toBeTruthy();
    expect(role, 'a tier session must not be a guest').not.toBe('guest');
  });
});

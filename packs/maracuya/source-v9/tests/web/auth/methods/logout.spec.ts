import { test, expect } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls, auth, grafana } from '../../../../src/config';
import { loginViaGrafana } from '../../../../src/auth/uiLogin';
import { apiPost } from '../../../../src/inPageApi';
import { blockAnalytics } from '../../../../src/net';

/**
 * Logout as a self-contained scenario: raise OUR OWN one-off session (a real
 * email-OTP UI login in an isolated context) → confirm it is logged in →
 * POST /users/logout invalidates THAT session → clearing the cookie and
 * reloading /chat shows the guest login CTA again.
 *
 * A dedicated session, not the shared worker-scoped page from
 * `fixtures/authedWeb`: logging THAT one out would invalidate it server-side
 * for every other authed-chat test sharing the same worker (see that
 * fixture's docstring). An isolated context makes this scenario safe for its
 * neighbours, at the cost of needing a working code source (self-skips
 * otherwise).
 */
test.describe('web · способы входа · выход из аккаунта', () => {
  test('выход снова показывает на /chat призыв ко входу для гостя', async ({ browser }) => {
    test.setTimeout(90_000);
    if (!auth.userEmail || (auth.codeStrategy === 'grafana' ? !grafana.password : auth.codeStrategy === 'none')) {
      throw new Error('[PRECHECK_LOGOUT_AUTH] no working code source for the logout account');
    }

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);

      // 1) Raise our OWN session via a real email-OTP login (throws if no code
      // can be retrieved — the skip above already covers the expected case).
      await loginViaGrafana(page, auth.userEmail);
      await expect(app.loginCta()).toHaveCount(0); // logged in

      // 2) Log out THIS session. The httpOnly session cookie this real UI login
      // set only authenticates this same page (see fixtures/authedWeb docstring)
      // — call through the page's own fetch (apiPost), not page.request.
      await apiPost(page, `${urls.api}/users/logout`, {});
      await page.context().clearCookies();
      await page.reload({ waitUntil: 'domcontentloaded' });

      // 3) Guest again: the login CTA is back.
      await expect(app.loginCta()).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});

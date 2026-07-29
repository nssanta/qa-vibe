import { test, expect } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { auth, grafana, urls } from '../../../../src/config';
import { retrieveVerificationCode } from '../../../../src/auth/codeRetriever';
import { blockAnalytics } from '../../../../src/net';

/**
 * Full passwordless email-OTP login, walked step by step: identifier → submit
 * → OTP step → code retrieval → digit entry → authenticated chat. This is a
 * discrete check of the login *method* itself — distinct from
 * `tests/web/login-grafana.spec.ts` (drives the same mechanism through the
 * `loginViaGrafana` black-box helper) and from `tests/web/login.spec.ts`
 * (only checks the identifier→OTP-step transition, never enters a code).
 * Submitting the identifier emails a real one-time code to `auth.userEmail` —
 * that's the method working as intended, not a paid/spend action, so it needs
 * no `requireSpendAllowed()` gate.
 *
 * Own browser context with NO storage state, via the `browser` fixture: this
 * file lives under tests/web/auth (methods cluster), which the `web-auth`
 * project resolves with an already cookie-injected storageState.user — not
 * the from-scratch guest state this scenario needs to prove out. A fresh
 * context sidesteps whatever project it actually runs under (same trick as
 * the neighbouring guest-bootstrap/logout/tariff-session specs).
 */
test.describe('web · способы входа · вход по коду на email', () => {
  test('гость завершает вход по коду с email и перестаёт быть гостем', async ({ browser }) => {
    test.setTimeout(90_000);
    if (!auth.userEmail || (auth.codeStrategy === 'grafana' ? !grafana.password : auth.codeStrategy === 'none')) {
      throw new Error('[PRECHECK_OTP] no working code source for E2E_USER_EMAIL');
    }

    const context = await browser.newContext({ baseURL: urls.web });
    try {
      const page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);

      await app.gotoLogin();
      await app.fillIdentifier(auth.userEmail);
      const requestedAt = Date.now();
      await app.continueButton().click();
      // POST /users/login/code succeeds → the 6-digit code step (with a "Назад"
      // control) mounts.
      await expect(app.otpStep()).toBeVisible({ timeout: 20_000 });

      const code = await retrieveVerificationCode(auth.userEmail, requestedAt);
      expect(code, '[OTP_NOT_FOUND] check LOG_LOGIN_CODES and GRAFANA_PASSWORD').toBeTruthy();

      await app.enterOtp(code!);
      await app.waitForChatReady();

      // Authenticated now: the guest login CTA is gone, and the SPA's own
      // persisted auth state (not just "the page navigated") resolves to a
      // real, non-guest user.
      await expect(app.loginCta()).toHaveCount(0);
      const role = await page.evaluate(() => {
        try {
          return (JSON.parse(localStorage.getItem('userStore') ?? '{}') as { state?: { user?: { role?: string } } })
            .state?.user?.role ?? null;
        } catch {
          return null;
        }
      });
      expect(role, 'a completed email-OTP login must resolve to a non-guest user').not.toBe('guest');
    } finally {
      await context.close();
    }
  });
});

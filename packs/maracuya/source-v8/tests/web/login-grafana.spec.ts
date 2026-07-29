import { test, expect } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';
import { auth, grafana } from '../../src/config';
import { loginViaGrafana } from '../../src/auth/uiLogin';

/**
 * End-to-end passwordless login driven through the UI: enter the email, let the
 * app request a code, pull that one-time code back from Grafana/Loki (the gateway
 * logs it when LOG_LOGIN_CODES is on), type it into the OTP boxes, and land
 * authenticated in the chat. No mailbox access is involved.
 *
 * Self-skips unless E2E_CODE_STRATEGY=grafana and GRAFANA_PASSWORD are set. Lives
 * outside tests/web/auth so it runs under the guest project (a guest may open
 * /auth/login without being redirected away).
 */
test.describe('web · вход через код из Grafana', () => {
  test('выполняет вход, считывая присланный код из Grafana', async ({ page }) => {
    if (auth.codeStrategy !== 'grafana' || !grafana.password) {
      throw new Error('[PRECHECK_GRAFANA] E2E_CODE_STRATEGY=grafana and GRAFANA_PASSWORD are required');
    }
    // Reading the one-time code from Grafana can poll up to GRAFANA_CODE_TIMEOUT_MS
    // (90s) — the 45s global timeout would kill this before the code arrives, so
    // give the whole login flow room (this was a real false-timeout for testers).
    test.setTimeout(150_000);
    await loginViaGrafana(page, auth.userEmail);
    // loginViaGrafana already waited for the composer; assert we are authenticated
    // in the chat (not bounced back to the login form).
    await expect(new WebApp(page).composer()).toBeVisible();
    await expect(page).toHaveURL(/\/chat/);
  });
});

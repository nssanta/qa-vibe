import type { Page } from '@playwright/test';
import { test, expect } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls, auth, grafana } from '../../../../src/config';
import { loginViaGrafana } from '../../../../src/auth/uiLogin';
import { apiGet, apiDelete } from '../../../../src/inPageApi';
import { blockAnalytics } from '../../../../src/net';
import { PAID_TIERS } from '../../../../src/tiers';

/**
 * Prefix for every email this spec generates. Kept as a named constant
 * (rather than inlined in the template literal) because it also doubles as
 * the string to search the admin panel/DB for if a run is ever interrupted
 * before its own cleanup runs (see the docstring below and the `finally`
 * block).
 */
const EMAIL_PREFIX = 'e2e-reg-';

/**
 * A fresh, consent-seeded storage state: no cookie-consent banner, no
 * cookies. Mirrors `consentState` in src/fixtures/authedWeb.ts (not exported
 * from there, so reproduced locally) — same trick, same reason: a brand-new
 * origin would otherwise show the consent banner and block the login form.
 */
const consentState = {
  cookies: [],
  origins: [{ origin: new URL(urls.web).origin, localStorage: [{ name: 'cookieConsentAccepted', value: 'true' }] }],
};

/**
 * Full registration of a brand-new user through the passwordless email-code
 * flow — this product has no separate "sign up" form. `POST /users/verify`
 * creates the account implicitly on the FIRST successful code verification
 * for an email that has never logged in before (see `apiLoginByEmail` in
 * src/auth/session.ts and the docstring on tests/setup/provision.spec.ts,
 * which relies on this exact same mechanism to provision the tier accounts).
 * So driving `loginViaGrafana` with a never-before-seen email IS the
 * registration flow, end to end: identifier -> code request -> OTP read back
 * from Grafana -> verify -> authenticated chat.
 *
 * IMPORTANT: THIS TEST CREATES A REAL USER ACCOUNT ON LIVE PROD, and removes
 * it itself at the end via `DELETE /users/me` — confirmed a real, immediate
 * self-delete (api-gateway/internal/users/api/user_handler.go:450 returns
 * 204, no soft/deactivation flag). If the run is interrupted mid-test (crash,
 * Ctrl+C, CI cancel), that cleanup never executes and the account remains on
 * prod. Every email this spec creates starts with `EMAIL_PREFIX` ("e2e-reg-"),
 * so a stray account can be found and removed manually (admin panel/DB) by
 * searching for that prefix.
 *
 * Runs in its own freshly-consented `browser.newContext()`, not the shared,
 * worker-scoped `authedWeb` page (src/fixtures/authedWeb.ts): that page is
 * already logged in as a DIFFERENT, long-lived account, and a real UI
 * login's httpOnly session cookie only authenticates the page that received
 * it — logging in again on that same page would just switch which account it
 * authenticates as, out from under every other test sharing the worker. This
 * file also lives under tests/web/auth (methods cluster), which the
 * `web-auth` project otherwise resolves with an already cookie-injected
 * storageState.user; passing `storageState: consentState` explicitly to
 * `newContext()` overrides that project default, so this scenario stays a
 * true from-scratch signup regardless of which project collects the file
 * (same trick as the neighbouring email-otp/logout/tariff-session specs).
 */
test.describe('web · способы входа · регистрация нового пользователя', () => {
  test('новый email проходит полный вход по коду, создаёт аккаунт и открывает чат', async ({ browser }) => {
    test.setTimeout(240_000);
    const strategyOk = auth.codeStrategy === 'grafana' ? !!grafana.password : auth.codeStrategy !== 'none';
    if (!strategyOk) {
      throw new Error(
        '[PRECHECK_REGISTRATION] no working code source configured — check E2E_CODE_STRATEGY/GRAFANA_PASSWORD',
      );
    }

    const email = `${EMAIL_PREFIX}${Date.now()}@maracuya.ru`;
    const context = await browser.newContext({ storageState: consentState });
    let page: Page | null = null;
    try {
      page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);

      // The registration flow itself: identifier -> code -> OTP -> authenticated
      // chat. This email has never logged in before, so /users/verify creates
      // the account right here, on the very first OTP entry.
      await loginViaGrafana(page, email);

      // 1) The session belongs to the just-created user, not some other account.
      const meRes = await apiGet<{ email?: string }>(page, `${urls.api}/users/me`);
      expect(meRes.ok, `запрос GET /users/me должен быть успешным (status=${meRes.status})`).toBeTruthy();
      expect(meRes.json?.email, 'сессия после регистрации должна принадлежать новому email').toBe(email);

      // 2) A brand-new account gets a usable subscription straight away.
      //
      // NOT asserted as "free". A first run against prod returned `air`, because
      // the signup-grant promo is switched on there: api-gateway hands new
      // registrations a free subscription (domain/user.go — SignupGrantIssued,
      // admin-controlled via /admin/marketing/signup-grant). Pinning this to
      // `free` would make the test red every time marketing changes the promo,
      // which is a business decision, not a defect. What must hold is that a
      // fresh account really is provisioned with a valid plan — and the actual
      // plan is reported in the message so a change is visible in the log.
      const subRes = await apiGet<{ plan?: string }>(page, `${urls.api}/payments/user/subscription`);
      expect(
        subRes.ok,
        `запрос GET /payments/user/subscription должен быть успешным (status=${subRes.status})`,
      ).toBeTruthy();
      const plan = subRes.json?.plan ?? '';
      expect(
        PAID_TIERS as readonly string[],
        `новый аккаунт должен получить один из известных тарифов, а получил "${plan}". ` +
          `Тариф выше free означает, что включено промо для новых регистраций (signup-grant): ` +
          'на проде на 2026-07-28 новичкам выдавался air',
      ).toContain(plan);
      // eslint-disable-next-line no-console
      console.log(`[registration] новый аккаунт ${email} создан на тарифе "${plan}"`);

      // 3) Chat is usable — composer visible. Do NOT send a message: no need
      // to spend real inference just to prove registration landed in the chat.
      await expect(app.composer(), 'после регистрации композер чата должен быть виден').toBeVisible({
        timeout: 15_000,
      });
    } finally {
      // Mandatory cleanup, on ANY outcome above (assertion failure, thrown
      // error, or success): self-delete removes exactly the account this test
      // just created. apiDelete() never throws on its own (it catches
      // internally — see src/inPageApi.ts), but page.evaluate() can if the
      // page died mid-test, so this stays wrapped rather than assumed safe.
      if (page) {
        try {
          const delRes = await apiDelete(page, `${urls.api}/users/me`);
          // eslint-disable-next-line no-console
          console.log(
            `[registration] cleanup DELETE /users/me for ${email} → status=${delRes.status} ok=${delRes.ok}`,
          );
          if (!delRes.ok) {
            // eslint-disable-next-line no-console
            console.warn(
              `[registration] DELETE /users/me was not OK for ${email} (status=${delRes.status}) — either no ` +
                'account was ever created (registration failed before login completed) or the self-delete itself ' +
                `failed; if an account exists, find it by prefix "${EMAIL_PREFIX}"`,
            );
          }
        } catch (err) {
          // eslint-disable-next-line no-console
          console.warn(
            `[registration] cleanup threw for ${email}: ${(err as Error).message} — account may remain on prod, ` +
              `search by prefix "${EMAIL_PREFIX}"`,
          );
        }
      }
      await context.close();
    }
  });
});

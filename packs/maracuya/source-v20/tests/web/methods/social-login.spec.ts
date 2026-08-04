import { readFileSync } from 'node:fs';
import type { Cookie, Locator, Page } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import {
  urls,
  sessionCookieDomain,
  SOCIAL_PROVIDERS,
  socialStateFile,
  hasSocialState,
  type SocialProvider,
} from '../../../src/config';
import { apiGet } from '../../../src/inPageApi';
import { blockAnalytics } from '../../../src/net';

/**
 * Real social-login sign-in, replayed from a saved PROVIDER session — this
 * spec never types a password anywhere.
 *
 * Why a saved session instead of driving the provider's own form: the sign-in
 * page lives on the provider's domain (vk.com, passport.yandex.ru,
 * accounts.google.com, ...), and providers actively fight automation there —
 * CAPTCHA, new-IP/device challenges, 2FA. Scripting that would produce a test
 * that goes red from the PROVIDER's bot defenses, not from OUR defect (see
 * suite-manifest.json -> nonAcceptance "oauth-full-flow"). The neighbouring
 * tests/web/methods/oauth-redirect.spec.ts covers exactly that boundary: it
 * verifies OUR /init contract (client_id, redirect_uri) and deliberately never
 * reaches a real login form. THIS spec goes one step further: a human signs in
 * ONCE via `npm run auth:social` (scripts/auth-social.mjs), Playwright's
 * `browser.newContext({ storageState })` replays that browser session, and the
 * provider recognises it and lets a later automated click through with no
 * password typed here at all — so this is the one place that exercises a
 * REAL, complete login round trip end to end.
 *
 * These saved files ARE access to the underlying provider accounts, exactly
 * like any other credential (see src/config.ts socialStateFile/hasSocialState
 * and scripts/auth-social.mjs docstrings) — dedicated test accounts only,
 * never personal ones. `.auth/` is git-ignored so the files never leave the
 * machine that recorded them.
 *
 * Skip policy — deliberately narrow: the ONLY skip in this file is "nothing
 * was ever recorded for this provider" (`hasSocialState` false). Once a
 * session file exists, a human has already told us this login is expected to
 * work, so anything else that goes wrong — an expired session, a region
 * block, an unrecognised page state — is a hard FAILURE, not a quiet skip.
 * That is a deliberate choice: a run can be started over a VPN in an allowed
 * region, in which case even Google must succeed; silently skipping on a
 * region block would let a real regression there go unnoticed forever. (This
 * is intentionally stricter than tests/web/auth/methods/telegram-auth.spec.ts,
 * which authenticates via a signed Mini-App payload rather than a replayed
 * browser session and treats its OWN region block as a skip — a different
 * mechanism under a per-file policy, not a contradiction of this one.)
 *
 * Provider coverage: SOCIAL_PROVIDERS is vk/yandex/google/ok/mail — five of
 * the six buttons on the login form. Telegram is excluded on purpose: it
 * authenticates through a signed Mini App payload, not a replayable browser
 * session, and is covered separately by telegram-auth.spec.ts. OK and Mail run
 * on the very same VK ID domain as VK under the hood (see
 * oauth-redirect.spec.ts's docstring), but each still needs its OWN recorded
 * file — there is no fallback to the vk session file here.
 */

/** Button label + human-readable name per provider, for the click and for RU messages. */
interface ProviderInfo {
  /** Exact accessible name of the button on the login form (src/selectors/web.ts SOCIAL_BUTTONS). */
  buttonLabel: string;
  /** Human-readable provider name used in Russian test titles / assertion / failure messages. */
  name: string;
}

const PROVIDER_INFO: Record<SocialProvider, ProviderInfo> = {
  vk: { buttonLabel: 'Войти через VK', name: 'VK' },
  yandex: { buttonLabel: 'Войти через Yandex', name: 'Yandex' },
  google: { buttonLabel: 'Войти через Google', name: 'Google' },
  ok: { buttonLabel: 'Войти через OK', name: 'OK' },
  mail: { buttonLabel: 'Войти через Mail', name: 'Mail' },
};

/** Shape of a saved storageState JSON file — matches Playwright's own format exactly. */
interface SavedStorageState {
  cookies: Cookie[];
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

/** Is this cookie's domain OUR OWN site (as opposed to a provider's)? */
function isOwnSiteCookie(domain: string): boolean {
  const host = domain.replace(/^\./, '');
  return host === sessionCookieDomain || host.endsWith(`.${sessionCookieDomain}`);
}

/**
 * Load a saved provider session with OUR OWN site's cookies/localStorage
 * stripped out, keeping only the provider's own domain(s).
 *
 * `scripts/auth-social.mjs` captures `context.storageState()` right after the
 * human finishes signing in — at that exact moment the browser ALSO holds a
 * freshly issued cookie for our own site (an unavoidable side effect of
 * completing the round trip in order to record the provider's session at
 * all). That cookie is long-lived (api-gateway internal/config/config.go
 * SessionTTL defaults to 1440h / 60 days), and maracuya_web's useUserStore
 * persists `isAuth`/`user` into localStorage on top of it. Left in place,
 * either one lets maracuya_web's LoginPage bounce an already-authenticated
 * visitor straight to /chat on mount (see its `isAuth` effect) — before this
 * spec ever gets to click a button. That would only prove our OWN old cookie
 * still works, not that the PROVIDER's session does, which is the one thing
 * this spec exists to check. Stripping our own origin back out forces a real,
 * fresh, click-driven round trip through the provider on every single run,
 * regardless of how recently `npm run auth:social` last recorded it.
 */
function providerOnlySessionState(provider: SocialProvider): SavedStorageState {
  const raw = JSON.parse(readFileSync(socialStateFile(provider), 'utf8')) as SavedStorageState;
  const ourOrigin = new URL(urls.web).origin;
  return {
    cookies: raw.cookies.filter((cookie) => !isOwnSiteCookie(cookie.domain)),
    origins: raw.origins.filter((origin) => origin.origin !== ourOrigin),
  };
}

/**
 * The three externally-observable outcomes of clicking a social-login
 * button, plus a fallback when none of them shows up in time:
 *  - 'home'      — landed back on our own site, chat composer rendered.
 *  - 'password'  — still on the provider, which is asking to sign in again
 *                  (a native password field never appears anywhere in OUR
 *                  OWN reachable login flow — see file history/PR notes).
 *  - 'geo-block' — maracuya_web's own "Вход недоступен" modal
 *                  (SocialGeoBlockModal.tsx, ru/auth.json socialBtn.geoBlockedTitle).
 *                  Google can reach this WITHOUT any network call at all when
 *                  the boot flag already marks it blocked
 *                  (SocialAuthButtons.tsx isBlocked -> GoogleAuthButton.tsx
 *                  early return), so watching only the network response to
 *                  `/users/google/init` would miss that path — the modal is
 *                  the one signal common to both routes.
 *  - 'timeout'   — none of the above; an unrecognised state.
 */
type LoginOutcome = 'home' | 'password' | 'geo-block' | 'timeout';

/** Tags a locator wait with its outcome label, without ever rejecting. */
function tagged(label: LoginOutcome, wait: Promise<unknown>): Promise<LoginOutcome> {
  return wait.then(() => label);
}

/** Race the three observable outcomes of a social-login click; see LoginOutcome above. */
async function waitForLoginOutcome(page: Page, composer: Locator, timeoutMs: number): Promise<LoginOutcome> {
  return Promise.race([
    tagged('home', composer.waitFor({ state: 'visible', timeout: timeoutMs })),
    tagged(
      'password',
      page.locator('input[type="password"]').first().waitFor({ state: 'visible', timeout: timeoutMs }),
    ),
    tagged(
      'geo-block',
      page.getByText('Вход недоступен', { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs }),
    ),
  ]).catch((): LoginOutcome => 'timeout');
}

/** The slice of api-gateway's User DTO this spec relies on for GET /users/me. */
interface MeResponse {
  role?: string;
}

test.describe('web · соцвход · реальный вход через провайдера (сохранённая сессия)', () => {
  for (const provider of SOCIAL_PROVIDERS) {
    const info = PROVIDER_INFO[provider];

    test(`${info.name}: сохранённая сессия провайдера реально авторизует через кнопку соцвхода`, async ({
      browser,
    }) => {
      test.setTimeout(120_000);

      // The ONLY skip in this file — see file docstring for why everything
      // past this point (including a region block) is a hard failure instead.
      test.skip(
        !hasSocialState(provider),
        `[SETUP] нет сохранённой сессии ${info.name} — выполните \`npm run auth:social -- ${provider}\`; тест входит через провайдера повторным использованием сессии, пароли в тесте не вводятся`,
      );

      const context = await browser.newContext({ storageState: providerOnlySessionState(provider) });
      try {
        const page = await context.newPage();
        await blockAnalytics(page);
        const app = new WebApp(page);

        await app.gotoLogin();
        await app.socialButton(info.buttonLabel).click();

        const outcome = await waitForLoginOutcome(page, app.composer(), 45_000);

        if (outcome === 'geo-block') {
          throw new Error(
            `вход через ${info.name} отбит гео-гейтом (SOCIAL_LOGIN_REGION_BLOCKED). Это не про наш регион: проверено 2026-07-28, наш IP — США, блокировать настроено только RU (SOCIAL_GEOGATE_COUNTRIES=RU), а 403 приходит всё равно, потому что gateway видит адрес своего прокси (сервер в РФ), а не клиента. Значит под блок попадают ВСЕ пользователи, откуда бы ни заходили, и VPN не поможет — чинить на стороне gateway (реальный IP клиента через X-Forwarded-For + trusted proxies) либо выключить гейт`,
          );
        }
        if (outcome === 'password') {
          throw new Error(
            `сессия ${info.name} протухла — провайдер снова просит войти вместо того, чтобы пропустить по сохранённой сессии (сейчас на ${page.url()}); обновите её командой \`npm run auth:social -- ${provider}\``,
          );
        }
        if (outcome === 'timeout') {
          throw new Error(
            `${info.name}: после клика по кнопке соцвхода за 45с не случилось ни возврата в чат, ни формы пароля провайдера, ни экрана "Вход недоступен" — сейчас на ${page.url()}`,
          );
        }

        // outcome === 'home' — confirm REAL authentication, not just the redirect landing.
        await expect(
          app.composer(),
          `${info.name}: композер чата должен быть виден после входа через провайдера`,
        ).toBeVisible();

        const me = await apiGet<MeResponse>(page, `${urls.api}/users/me`);
        expect(
          me.ok,
          `${info.name}: GET /users/me должен вернуть успех после входа через провайдера, получено status=${me.status}`,
        ).toBeTruthy();
        expect(me.json, `${info.name}: тело ответа GET /users/me должно быть непустым JSON`).toBeTruthy();
        expect(
          me.json?.role,
          `${info.name}: GET /users/me не должен возвращать гостевую роль после входа через провайдера`,
        ).not.toBe('guest');
      } finally {
        // Only the browser context is torn down. The provider account itself is
        // a durable test fixture (see file docstring) — never deleted here.
        await context.close();
      }
    });
  }
});

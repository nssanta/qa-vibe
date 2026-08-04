import { test, expect } from '../../../src/fixtures/web';
import { WebApp, SOCIAL_BUTTONS } from '../../../src/selectors/web';
import { urls } from '../../../src/config';

/**
 * Guest-only contract check for the social-login buttons on the login page.
 *
 * Scope: for every provider we call the gateway's own `/users/<provider>/init`
 * endpoint and verify it points at the CORRECT provider domain with a non-empty
 * `client_id` and a `redirect_uri` that lands back on OUR web origin. We
 * deliberately go NO further than that — we never follow through to the
 * provider's own login page and never complete a real social login. That page
 * lives on a foreign domain (accounts.google.com, oauth.yandex.ru, id.vk.ru,
 * oauth.telegram.org, ...) with its own anti-bot defenses: CAPTCHA, new-IP/device
 * challenges, Telegram's in-app confirmation step. A test that tried to walk
 * through it would end up red from the PROVIDER's protections, not from a defect
 * of ours (see suite-manifest.json → nonAcceptance "oauth-full-flow" for the
 * same reasoning). This spec catches exactly what actually breaks on OUR side
 * after a deploy: an expired/blank client_id, a wrong redirect_uri, or a
 * forgotten environment variable.
 *
 * IMPORTANT — the six providers are NOT uniform, verified directly against the
 * api-gateway source (internal/users/api/):
 *  - Telegram's `/telegram/init` (telegram_oidc_handler.go) issues a genuine
 *    HTTP 302 via `c.Redirect` — a real `location`-header redirect.
 *  - Google/Yandex (oauth_handler.go) and VK/OK/Mail (vk_oauth_handler.go)
 *    instead answer `200 OK` with a JSON `{ auth_url }` body; the SPA reads that
 *    field and does `window.location.href = data.auth_url` itself (see
 *    maracuya_web GoogleAuthButton.tsx / oauthLogin.ts). There is no
 *    server-side redirect to inspect for these five.
 * Each case below is asserted the way its own provider actually answers rather
 * than assuming one uniform 3xx shape for all six.
 *
 * Also verified: OK and Mail are login "methods" of the very same VK ID
 * application as VK (see vk_oauth_handler.go socialVKInit — they differ only by
 * a `provider=ok_ru`/`provider=mail_ru` query hint), so their auth_url lands on
 * the SAME VK ID domain as VK itself (default `id.vk.ru`, via VK_AUTH_BASE_URL),
 * NOT on connect.ok.ru / oauth.mail.ru.
 */

interface OAuthProviderCase {
  /** URL slug: GET {urls.api}/users/<slug>/init */
  slug: 'google' | 'yandex' | 'vk' | 'ok' | 'mail' | 'telegram';
  /** Human-readable provider name for Russian assertion/test messages. */
  name: string;
  /** How a SUCCESSFUL call answers — see file docstring for the source-verified split. */
  style: 'redirect' | 'json';
  /** Hostname pattern the provider's authorization URL must match. */
  domainPattern: RegExp;
  /**
   * Google/Yandex/Telegram REQUIRE `redirect_uri` as a query param (400
   * "redirect_uri is required" without it) and echo it back verbatim into
   * auth_url. VK/OK/Mail IGNORE any client-supplied redirect_uri and always use
   * the trusted server-side config (VK_REDIRECT_URI) — for those we send
   * nothing and only check that the server's OWN value lands on our domain.
   */
  clientRedirectUri: boolean;
}

const PROVIDERS: readonly OAuthProviderCase[] = [
  {
    slug: 'google',
    name: 'Google',
    style: 'json',
    // accounts.google.com is hardcoded in api-gateway (service/social.go buildAuthURL).
    domainPattern: /^accounts\.google\.com$/i,
    clientRedirectUri: true,
  },
  {
    slug: 'yandex',
    name: 'Yandex',
    style: 'json',
    // oauth.yandex.ru is hardcoded in api-gateway (service/social.go YandexProvider.GetAuthURL).
    domainPattern: /^oauth\.yandex\.(ru|com)$/i,
    clientRedirectUri: true,
  },
  {
    slug: 'vk',
    name: 'VK',
    style: 'json',
    // VK ID base domain: id.vk.ru (current default), historically oauth.vk.com / id.vk.com.
    domainPattern: /^(id\.|oauth\.)?vk\.(ru|com)$/i,
    clientRedirectUri: false,
  },
  {
    slug: 'ok',
    name: 'OK',
    style: 'json',
    // Same VK ID domain as `vk` — OK is VK ID with provider=ok_ru, NOT connect.ok.ru.
    domainPattern: /^(id\.|oauth\.)?vk\.(ru|com)$/i,
    clientRedirectUri: false,
  },
  {
    slug: 'mail',
    name: 'Mail',
    style: 'json',
    // Same VK ID domain as `vk` — Mail is VK ID with provider=mail_ru, NOT oauth.mail.ru.
    domainPattern: /^(id\.|oauth\.)?vk\.(ru|com)$/i,
    clientRedirectUri: false,
  },
  {
    slug: 'telegram',
    name: 'Telegram',
    style: 'redirect',
    // oauth.telegram.org is hardcoded in api-gateway (telegram_oidc_handler.go).
    domainPattern: /^oauth\.telegram\.org$/i,
    clientRedirectUri: true,
  },
] as const;

const ourWebHost = new URL(urls.web).hostname;

test.describe('web · соцвход · редирект к провайдеру', () => {
  for (const provider of PROVIDERS) {
    test(`${provider.name}: /init отдаёт корректный переход к провайдеру`, async ({ request }) => {
      const sentRedirectUri = `${urls.web}/auth/${provider.slug}/callback`;
      const query = provider.clientRedirectUri ? `?redirect_uri=${encodeURIComponent(sentRedirectUri)}` : '';
      const initUrl = `${urls.api}/users/${provider.slug}/init${query}`;

      // Guest context, no auth needed. maxRedirects: 0 so we inspect the
      // gateway's OWN answer instead of actually following it to the provider.
      const response = await request.get(initUrl, { maxRedirects: 0 });
      const status = response.status();

      // A geo-gated provider (google/telegram) answers with an error instead of a
      // usable auth_url. That FAILS here rather than skipping — a deliberate team
      // decision: nothing about this check needs setting up, so there is no
      // "not configured" state to skip on, and a permanent skip would leave two
      // sign-in methods silently unchecked forever. Run from a permitted region
      // (VPN) and the same test verifies them for real.
      //
      // Expect this to be red for Google and Telegram on a Russian IP. That is
      // not flakiness — it is the suite stating plainly which sign-in methods it
      // could not reach from here.
      if (status === 400 || status === 403 || status === 404) {
        const body = await response.text();
        expect(
          status,
          `${provider.name}: init ответил ${status} вместо ссылки на провайдера. Тело: ${body}. ` +
            'Если это SOCIAL_LOGIN_REGION_BLOCKED — гео-гейт отбивает ЛЮБОГО клиента, а не только из ' +
            'закрытых стран. Проверено 2026-07-28: наш IP — США, блокировать настроено только RU ' +
            '(SOCIAL_GEOGATE_COUNTRIES=RU), но 403 приходит всё равно, потому что gateway видит адрес ' +
            'своего прокси (сервер в РФ), а не клиента. VPN не поможет — чинить надо на стороне gateway ' +
            '(прокидывать X-Forwarded-For с trusted proxies) либо выключить гейт',
        ).toBeLessThan(400);
      }

      let authUrlRaw: string | undefined;
      if (provider.style === 'redirect') {
        expect(status, `${provider.name}: init должен ответить 3xx-редиректом на провайдера`).toBeGreaterThanOrEqual(
          300,
        );
        expect(status, `${provider.name}: init должен ответить 3xx-редиректом на провайдера`).toBeLessThan(400);
        authUrlRaw = response.headers()['location'];
        expect(authUrlRaw, `${provider.name}: у редиректа init должен быть заголовок location`).toBeTruthy();
      } else {
        expect(status, `${provider.name}: init должен ответить 200 с телом {auth_url}`).toBe(200);
        const payload = (await response.json()) as { auth_url?: string };
        authUrlRaw = payload.auth_url;
        expect(authUrlRaw, `${provider.name}: в ответе init должен быть непустой auth_url`).toBeTruthy();
      }

      const authUrl = new URL(authUrlRaw!);
      expect(
        provider.domainPattern.test(authUrl.hostname),
        `${provider.name}: домен "${authUrl.hostname}" не совпал с ожидаемым доменом провайдера (${provider.domainPattern})`,
      ).toBe(true);

      const clientId = authUrl.searchParams.get('client_id');
      expect(
        clientId,
        `${provider.name}: client_id в auth_url пуст — похоже на забытую переменную окружения после деплоя`,
      ).toBeTruthy();

      const redirectUri = authUrl.searchParams.get('redirect_uri');
      expect(redirectUri, `${provider.name}: redirect_uri в auth_url пуст`).toBeTruthy();

      if (provider.clientRedirectUri) {
        // Google/Yandex/Telegram must echo back EXACTLY what we sent.
        expect(
          redirectUri,
          `${provider.name}: redirect_uri в auth_url должен совпасть с переданным нами значением`,
        ).toBe(sentRedirectUri);
      } else {
        // VK/OK/Mail ignore the client value — check the server's OWN configured
        // redirect_uri points at our domain (its exact path is not this test's business).
        expect(
          new URL(redirectUri!).hostname,
          `${provider.name}: redirect_uri "${redirectUri}" должен указывать на наш домен ${ourWebHost}, а не на провайдера или посторонний хост`,
        ).toBe(ourWebHost);
      }
    });
  }
});

test.describe('web · соцвход · кнопки на форме входа', () => {
  /** Catches the case where a social button was accidentally removed from the form. */
  test('на странице логина присутствуют все кнопки соцвхода', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    for (const label of SOCIAL_BUTTONS) {
      await expect(app.socialButton(label), `кнопка соцвхода "${label}" должна быть на форме логина`).toBeVisible();
    }
  });
});

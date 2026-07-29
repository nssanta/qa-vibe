import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { urls, telegramAuth } from '../../../../src/config';

/**
 * Full-stack Telegram Mini App login: forge a validly-signed `initData`
 * payload with our OWN bot token and drive it through the real gateway.
 *
 * This is NOT a bypass of Telegram's protection. A Telegram Mini App is
 * authenticated by having the bot's own backend re-derive an HMAC-SHA256 over
 * the launch payload, using a secret key derived from the bot token, and
 * comparing it to the `hash` Telegram attached. The bot token is OURS (see
 * E2E_TELEGRAM_BOT_TOKEN / api-gateway env.prod's TELEGRAM_BOT_TOKEN), so
 * signing test launch data with it is exactly what Telegram itself does when
 * a real user opens the Mini App — there is no shortcut and no protection
 * being sidestepped. What this spec covers is entirely api-gateway's side of
 * the contract: signature verification
 * (api-gateway/internal/users/api/telegram_miniapp_handler.go,
 * verifyTelegramInitData), user creation, and session issuance. It does NOT
 * cover the real Telegram client, the Mini App frontend's own launch-param
 * handling, or Telegram signing a real user's launch.
 *
 * The mirror case (a tampered/invalid signature must be REJECTED) is already
 * covered by tests/telegram/smoke.spec.ts — "инициирует обмен авторизацией
 * мини-приложения с живым gateway" and "не достигает экрана авторизованного
 * чата с невалидными launch-данными" both post fabricated (non-matching)
 * launch data to this same POST /users/miniapp/auth endpoint and assert a
 * 400/401/403 rejection — so that case is intentionally not duplicated here.
 *
 * Geo-gate: POST /users/miniapp/auth sits behind api-gateway's SocialRegionGate
 * (router.go: socialGate), which blocks Google/Telegram login by caller IP.
 * SocialGeoGateCountries defaults to "RU" (internal/config/config.go) and
 * api-gateway's env.prod does not override it, so on THIS stand a call from an
 * RU IP is rejected with 403 SOCIAL_LOGIN_REGION_BLOCKED before the signature
 * is ever checked — confirmed live from this exact machine.
 *
 * That case FAILS the test rather than skipping it, by team decision: the spec
 * only reaches the request when a bot token is configured, meaning someone set
 * this up and expects Telegram login to work — running from a permitted region
 * (VPN) is part of that setup. A permanent skip would quietly leave a login
 * method unchecked. The only skip here is "no bot token configured", i.e. nobody
 * asked for this check yet.
 *
 * Alternate, non-gated Telegram login path? Investigated and ruled out.
 * router.go gates every other Telegram login route the same way
 * (/social/telegram/nonce, /social/telegram/oidc, /social/telegram,
 * /telegram/init+/telegram/callback, /miniapp/auth). The one Telegram route
 * NOT behind socialGate, /telegram/desktop/init + /telegram/desktop/callback,
 * is a real interactive OIDC federation (telegram_oidc_handler.go): init
 * redirects the browser to Telegram's own hosted authorization endpoint with
 * PKCE, and the callback exchanges the returned code and verifies Telegram's
 * OWN Ed25519-signed id_token (verifyTelegramOIDCToken). That signature has
 * nothing to do with the bot token — only Telegram holds that OIDC signing
 * key — so it cannot be forged here, and driving it for real would need an
 * actual, interactively-authenticated Telegram account (2FA and all), which
 * is exactly the kind of brittle dependency owning the bot token was meant to
 * avoid. So /users/miniapp/auth remains the only viable target.
 *
 * Talks to the gateway directly with plain `fetch` (no browser/page), the same
 * way src/auth/gateway.ts's bootstrapGuest/verifyCode do — this is a pure API
 * contract check. Note TelegramMiniAppAuth never calls h.setCookie (unlike
 * Login/Guest/OAuth/MaxMiniAppAuth, which all do — see the handler); that
 * looks like a gap on the gateway side, flagged separately, not fixed here.
 * The only usable credential it returns is `tokens.access_token`, which
 * JWTAuthMiddleware accepts as a Bearer token (checked before any cookie — see
 * middleware.go), so that is what authenticates the follow-up /users/me and
 * cleanup DELETE /users/me calls — no browser context needed at all.
 */

/** Fields hashed into Telegram's `data_check_string`, before `hash` is attached. */
interface InitDataFields {
  auth_date: string;
  user: string;
}

/** The slice of api-gateway's TokenPair (dto.go) this spec relies on. */
interface MiniAppTokens {
  access_token: string;
}

/**
 * The slice of api-gateway's User DTO (dto.go) this spec relies on — same
 * shape for the miniapp/auth response's `user` and the GetMe (/users/me)
 * response body (both are mapDomainUserToDTO output).
 */
interface MiniAppUserDTO {
  telegram_id?: string;
  role: string;
  auth_methods: string[];
}

/** The slice of api-gateway's AuthResponse (dto.go) this spec relies on. */
interface MiniAppAuthResponse {
  user: MiniAppUserDTO;
  tokens: MiniAppTokens;
  is_new_user: boolean;
}

/**
 * Rebuilds api-gateway's `data_check_string` exactly as
 * verifyTelegramInitData's computeExpected() does: every field except `hash`
 * (and `signature`, which this spec never sends), sorted lexicographically by
 * key, joined as `key=value` with `\n`.
 */
function dataCheckString(fields: InitDataFields): string {
  return Object.entries(fields)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

/**
 * Signs `fields` exactly as Telegram signs real Mini App launch data, and as
 * api-gateway re-derives it in computeExpected():
 *   secret_key = HMAC_SHA256(key: "WebAppData", data: botToken)
 *   hash       = HMAC_SHA256(key: secret_key,   data: data_check_string), hex
 */
function signInitData(fields: InitDataFields, botToken: string): string {
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  return createHmac('sha256', secretKey).update(dataCheckString(fields)).digest('hex');
}

/** Assembles the wire `init_data` string the way api-gateway parses it (url.ParseQuery). */
function buildInitData(fields: InitDataFields, botToken: string): string {
  const params = new URLSearchParams();
  params.set('auth_date', fields.auth_date);
  params.set('user', fields.user);
  params.set('hash', signInitData(fields, botToken));
  return params.toString();
}

/** A deterministically-unique, obviously-fake Telegram identity for this run. */
function fakeTelegramUser(): { id: number; first_name: string; username: string } {
  // Real Telegram user ids are currently in the ~10-digit range and growing
  // slowly. Anchoring at 9*10^12 plus the current epoch-ms puts this many
  // orders of magnitude above any real id, while staying well inside
  // Number.MAX_SAFE_INTEGER and Go's int64 — and Date.now() makes reruns unique.
  const uniqueSuffix = Date.now();
  return {
    id: 9_000_000_000_000 + uniqueSuffix,
    first_name: 'E2E Telegram',
    username: `e2e_tg_${uniqueSuffix}`,
  };
}

/** Stringifies an auth response for a failure message WITHOUT ever exposing the minted session token. */
function summarizeAuthBody(body: unknown): string {
  if (body && typeof body === 'object') {
    const clone: Record<string, unknown> = { ...(body as Record<string, unknown>) };
    if ('tokens' in clone) clone.tokens = '[redacted]';
    return JSON.stringify(clone);
  }
  return String(body);
}

test.describe('web · способы входа · вход через Telegram Mini App', () => {
  test('валидно подписанные launch-данные Telegram создают сессию', async () => {
    test.skip(
      !telegramAuth.botToken,
      '[SETUP] не задан E2E_TELEGRAM_BOT_TOKEN — вход через Telegram проверить нечем; токен берётся из api-gateway env как TELEGRAM_BOT_TOKEN',
    );

    const fakeUser = fakeTelegramUser();
    const fields: InitDataFields = {
      auth_date: String(Math.floor(Date.now() / 1000)),
      user: JSON.stringify(fakeUser),
    };
    const initData = buildInitData(fields, telegramAuth.botToken);

    let accessToken = '';
    try {
      // 1) POST the validly-signed launch data to the real miniapp-auth endpoint.
      const authRes = await fetch(`${urls.api}/users/miniapp/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ init_data: initData }),
      });
      const authJson: unknown = await authRes.json().catch(() => null);

      // Region gate: the gateway blocks Google/Telegram login by caller IP
      // (SocialRegionGate, default-blocked country "RU" — see the file docstring),
      // and it rejects BEFORE the signature is ever checked.
      //
      // This is a FAILURE here, not a skip — a deliberate call by the team. The
      // spec only gets this far when a bot token was configured, i.e. somebody set
      // this up and expects Telegram login to work; running from a permitted
      // region (or via VPN) is part of that setup. Skipping would quietly hide a
      // login method nobody is checking. "Not configured" is the only thing that
      // skips, and that check already happened above.
      const regionBlocked =
        authRes.status === 403 &&
        !!authJson &&
        typeof authJson === 'object' &&
        (authJson as { code?: string }).code === 'SOCIAL_LOGIN_REGION_BLOCKED';
      expect(
        regionBlocked,
        'вход через Google и Telegram отбивается гео-гейтом (SOCIAL_LOGIN_REGION_BLOCKED) для ЛЮБОГО клиента. Проверено 2026-07-28: наш IP — США, блокировать настроено только RU (SOCIAL_GEOGATE_COUNTRIES=RU), но 403 приходит всё равно. Причина: gateway берёт c.ClientIP(), а до него доезжает адрес собственного прокси (сервер в РФ), а не адрес клиента — поэтому под блок попадают все, откуда бы ни заходили. VPN тут НЕ поможет. Чинится на стороне gateway: прокидывать реальный IP клиента (X-Forwarded-For + trusted proxies) либо отключить гейт. ' +
          'Подпись при этом даже не проверялась — запрос отбит раньше',
      ).toBe(false);

      expect(
        authRes.ok,
        `POST /users/miniapp/auth должен вернуть успех, получено status=${authRes.status}: ${summarizeAuthBody(authJson)}`,
      ).toBeTruthy();

      const auth = authJson as MiniAppAuthResponse | null;
      accessToken = auth?.tokens?.access_token ?? '';
      expect(accessToken, 'ответ должен содержать tokens.access_token — иначе сессию нечем продолжить').toBeTruthy();
      expect(auth?.is_new_user, 'первый вход с этим telegram id должен регистрировать нового пользователя').toBe(
        true,
      );
      expect(
        auth?.user?.telegram_id,
        'созданный пользователь должен быть привязан именно к нашему тестовому telegram id',
      ).toBe(String(fakeUser.id));
      expect(auth?.user?.role, 'пользователь, созданный через Telegram, не должен остаться гостем').not.toBe(
        'guest',
      );
      expect(auth?.user?.auth_methods ?? [], 'у пользователя должен быть привязан способ входа telegram').toContain(
        'telegram',
      );

      // 2) Confirm the user really exists server-side — a fresh, authenticated
      // GET /users/me with nothing but the session this call just minted.
      const meRes = await fetch(`${urls.api}/users/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const meJson: unknown = await meRes.json().catch(() => null);
      expect(
        meRes.ok,
        `GET /users/me с новой сессией должен быть успешным, получено status=${meRes.status}`,
      ).toBeTruthy();
      const me = meJson as MiniAppUserDTO | null;
      expect(
        me?.telegram_id,
        'GET /users/me должен подтвердить того же telegram-пользователя, что и ответ на авторизацию',
      ).toBe(String(fakeUser.id));
    } finally {
      // Mandatory best-effort cleanup: this spec creates a REAL account on live
      // prod. Runs on every outcome above — assertion failure, self-skip, or
      // success — because it lives in `finally`.
      if (accessToken) {
        try {
          const delRes = await fetch(`${urls.api}/users/me`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          // eslint-disable-next-line no-console
          console.log(
            `[telegram-auth] cleanup DELETE /users/me for telegram id ${fakeUser.id} → status=${delRes.status}`,
          );
          if (!delRes.ok) {
            // eslint-disable-next-line no-console
            console.warn(
              `[telegram-auth] DELETE /users/me was not OK (status=${delRes.status}) for telegram id ` +
                `${fakeUser.id} / username "${fakeUser.username}" — find and remove manually (admin panel/DB) if it lingers`,
            );
          }
        } catch (err) {
          // eslint-disable-next-line no-console
          console.warn(
            `[telegram-auth] cleanup threw for telegram id ${fakeUser.id} / username "${fakeUser.username}": ` +
              `${(err as Error).message} — account may remain on prod, search by username prefix "e2e_tg_"`,
          );
        }
      } else {
        // eslint-disable-next-line no-console
        console.log(
          `[telegram-auth] no session was minted for telegram id ${fakeUser.id} (skip or early failure) — ` +
            'nothing to clean up via the session; if the account was somehow partially created despite the ' +
            'failed response, search by username prefix "e2e_tg_"',
        );
      }
    }
  });
});

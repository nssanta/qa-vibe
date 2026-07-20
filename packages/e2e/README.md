# maracuya E2E (Playwright)

End-to-end tests for the three platform frontends — **web** (`chat.maracuya.ru`),
**admin** (`admin-panel.maracuya.ru`) and **telegram** Mini App (`telegram.maracuya.ru`) —
driven against the **live RU stand** through real HTTP, exactly as a user would.

This workspace lives at the repo root (not inside the frontend repos) and touches no
application source — it only reads the deployed sites.

## Quick start

```bash
cd e2e
npm install
npm run install:browsers   # Chromium only
npm test                   # run everything against the RU stand
npm run report             # open the HTML report
```

No local stack is needed — the tests hit the deployed RU sites. Guest sessions are
bootstrapped automatically via the public gateway (`POST /users/guest`).

## What runs by default (no credentials)

| Project | Covers |
|---|---|
| `web-guest` | Guest lands on `/chat`; composer + core controls present; model/agent switcher opens; sidebar tabs (Чаты/Агенты/Папки); new-chat; login CTA → `/auth/login`; login page (6 social buttons, email/OTP step against the real gateway); public routes `/terms` `/privacy` `/rules`; root redirect; not-found |
| `admin` | Login form renders; empty & malformed-email submits blocked by field validation; wrong credentials rejected by the real gateway; unauthenticated dashboard bounces to `/login` |
| `telegram` | Mini App boots in a faked Telegram context (no `t.me` bounce); initiates the real `POST /users/miniapp/auth` exchange (live gateway rejects the unsigned launch data with 401); never reaches the guarded chat screen |

Current result: **24 passed, 6 skipped** (the skipped ones are the opt-in tiers below).

## Opt-in tiers (need credentials)

These self-skip with a clear reason until you provide credentials. Copy `.env.example`
to `.env` and fill in what you have.

### Authenticated web user (`web-auth` + guest chat send)

The RU stand is passwordless (email code). Pick one:

- **Inject a token** (simplest for CI): set `E2E_ACCESS_TOKEN` to a gateway access
  token (the `tokens.access_token` from `POST /users/guest` or `/users/verify`).
- **Passwordless login driven by the tests**: set `E2E_USER_EMAIL` (a `.ru/.su/.рф/.ai`
  address — the RU stand rejects `.com`) and `E2E_CODE_STRATEGY`:
  - `env` — paste the emailed code into `E2E_VERIFICATION_CODE`.
  - `mongo` — set `E2E_MONGO_URI` to a reachable mongo (e.g. an SSH tunnel to the
    prod DB); the code is read from `users_db.users.verification_code`. Requires
    `mongosh` on PATH.

To exercise a real chat completion (consumes a little quota):
```bash
E2E_ALLOW_CHAT=1 npm run test:web
```

### Authenticated admin (`admin` dashboard tier)

Set `E2E_ADMIN_TOKEN` to a valid admin **refresh** token. The admin app keeps its
access token in memory and its refresh token in `sessionStorage["adminRefreshToken"]`;
the fixture seeds that key and the app mints an access token on load.

## Layout

```
e2e/
  playwright.config.ts        # 4 projects: web-guest, web-auth, admin, telegram
  src/
    config.ts                 # env-driven URLs, credentials, flags
    global-setup.ts           # bootstraps guest/user/admin sessions → .auth/*.json
    capabilities.ts           # what auth was actually available (drives self-skip)
    auth/gateway.ts           # guest bootstrap + passwordless login via the gateway
    auth/codeRetriever.ts     # verification-code strategies (env | mongo | none)
    net.ts                    # blocks analytics/tracking beacons
    telegram/launch.ts        # fabricated Telegram launch params + WebApp stub
    fixtures/{web,admin,telegram}.ts
    selectors/web.ts          # page object for the chat app
  tests/
    web/         smoke · login · chat-guest · navigation · auth/authed-chat
    admin/       login · dashboard
    telegram/    smoke
```

## Notes

- **Selectors** anchor on accessible names / placeholders / Russian UI text and the few
  stable `data-*` hooks (`[data-state="send"]`, `dialog[aria-label="Change chat agent"]`),
  because the frontends ship almost no `data-testid`.
- **Default UI language is Russian**; assertions match the ru strings.
- **Target another environment** by overriding `WEB_URL` / `ADMIN_URL` / `TELEGRAM_URL` /
  `API_URL` / `SESSION_COOKIE_DOMAIN` in `.env` (e.g. point at `*.maracuya.dev`).
- **CI**: set `CI=1` for retries + the GitHub reporter. `.auth/`, `test-results/` and
  `playwright-report/` are git-ignored.
- The telegram authenticated chat surface cannot be tested against the live backend
  (initData must be signed by the real bot), so that tier is intentionally a boot +
  live-auth-exchange smoke rather than a full UI walkthrough.

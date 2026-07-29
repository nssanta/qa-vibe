import { config as loadEnv } from 'dotenv';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const rootDir = resolve(here, '..');

// Load .env from the e2e root if present (does not override real env vars).
loadEnv({ path: resolve(rootDir, '.env') });

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export const urls = {
  web: env('WEB_URL', 'https://chat.maracuya.ru'),
  admin: env('ADMIN_URL', 'https://admin-panel.maracuya.ru'),
  telegram: env('TELEGRAM_URL', 'https://telegram.maracuya.ru'),
  api: env('API_URL', 'https://api.maracuya.ru/gateway/api/v1'),
} as const;

export const sessionCookieDomain = env('SESSION_COOKIE_DOMAIN', 'maracuya.ru');

export const auth = {
  accessToken: process.env.E2E_ACCESS_TOKEN?.trim() || '',
  userEmail: env('E2E_USER_EMAIL', 'tester@maracuya.ru'),
  codeStrategy: env('E2E_CODE_STRATEGY', 'none') as 'env' | 'mongo' | 'grafana' | 'none',
  verificationCode: process.env.E2E_VERIFICATION_CODE?.trim() || '',
  mongoUri: process.env.E2E_MONGO_URI?.trim() || '',
  adminToken: process.env.E2E_ADMIN_TOKEN?.trim() || '',
  // Super-admin credentials for a fresh login each run (see auth/adminAuth.ts) —
  // preferred over a baked refresh token, which the gateway rotates/invalidates.
  adminEmail: process.env.E2E_ADMIN_EMAIL?.trim() || '',
  adminPassword: process.env.E2E_ADMIN_PASSWORD?.trim() || '',
} as const;

/**
 * Grafana/Loki access for the `grafana` code strategy: pull the one-time login
 * code the gateway logs when LOG_LOGIN_CODES is on. Only consulted when
 * E2E_CODE_STRATEGY=grafana. `gatewayContainer` is the Loki `container` label of
 * the gateway (prod app containers are `-prod`-suffixed); `lokiDatasource` is an
 * optional datasource uid/name override (auto-detected by type when blank).
 */
export const grafana = {
  url: env('GRAFANA_URL', 'https://grafana.maracuya.ru'),
  user: env('GRAFANA_USER', 'admin'),
  password: process.env.GRAFANA_PASSWORD?.trim() || '',
  lokiDatasource: process.env.GRAFANA_LOKI_DS?.trim() || '',
  gatewayContainer: env('GRAFANA_GATEWAY_CONTAINER', 'api-gateway-prod'),
  timeoutMs: Math.max(1000, Number(env('GRAFANA_CODE_TIMEOUT_MS', '45000')) || 45000),
  pollMs: Math.max(500, Number(env('GRAFANA_CODE_POLL_MS', '2500')) || 2500),
} as const;

/**
 * Durable `maracuya_session` cookie values for one pre-seeded account per paid
 * tier. These are provisioned once (see QA_GUIDE.md) and injected as-is — the
 * harness never writes to the backend. A blank value self-skips that tier.
 */
export const tierSessions = {
  free: process.env.E2E_SESSION_FREE?.trim() || '',
  air: process.env.E2E_SESSION_AIR?.trim() || '',
  plus: process.env.E2E_SESSION_PLUS?.trim() || '',
  pro: process.env.E2E_SESSION_PRO?.trim() || '',
} as const;

/**
 * Per-tier login emails. When a tier has no seed-once cookie (above) but has an
 * email here and E2E_CODE_STRATEGY can obtain a code (e.g. `grafana`), global-setup
 * logs the tier in by requesting a code and reading it back — no mailbox access
 * needed. The accounts and their subscriptions are provisioned out of band (admin
 * panel); the harness only authenticates. A blank value skips that tier.
 */
export const tierEmails = {
  free: process.env.E2E_EMAIL_FREE?.trim() || '',
  air: process.env.E2E_EMAIL_AIR?.trim() || '',
  plus: process.env.E2E_EMAIL_PLUS?.trim() || '',
  pro: process.env.E2E_EMAIL_PRO?.trim() || '',
} as const;

const headed = env('E2E_HEADED', '0') === '1';
const slowMoRaw = process.env.E2E_SLOWMO?.trim();

export const flags = {
  allowChat: env('E2E_ALLOW_CHAT', '0') === '1',
  // Gates scenarios that consume real resources on prod (successful chat
  // completions, image generation). Off by default so a routine run is cheap.
  allowSpend: env('E2E_ALLOW_SPEND', '0') === '1',
  // HEADLESS by default — no browser windows at all, so `--ui` and a bare
  // `npx playwright test` never spawn flickering windows. A single visible
  // window opens only when explicitly asked via E2E_HEADED=1 (set by
  // `./qa.sh --demo` and `./qa.sh --headed`).
  headless: !headed,
  // Per-action delay in ms. The visible watch mode defaults to 500ms so a tester
  // can follow each step; headless runs go full speed. Override via E2E_SLOWMO.
  slowMo: slowMoRaw ? Math.max(0, Number(slowMoRaw) || 0) : headed ? 500 : 0,
  ci: !!process.env.CI,
} as const;

// Where global-setup writes the storage-state files consumed by the projects.
export const authDir = resolve(rootDir, '.auth');
export const storageState = {
  guest: resolve(authDir, 'guest.json'),
  user: resolve(authDir, 'user.json'),
  admin: resolve(authDir, 'admin.json'),
  free: resolve(authDir, 'free.json'),
  air: resolve(authDir, 'air.json'),
  plus: resolve(authDir, 'plus.json'),
  pro: resolve(authDir, 'pro.json'),
} as const;

/** Social providers whose sign-in can be replayed from a saved browser session. */
export const SOCIAL_PROVIDERS = ['vk', 'yandex', 'google', 'ok', 'mail'] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

/**
 * Browser state saved by `npm run auth:social` — one file per provider, holding
 * the cookies of the PROVIDER's own domain (vk.com, passport.yandex.ru, …).
 *
 * Why saved state instead of typing a password in the test: the sign-in page
 * belongs to the provider, and providers actively fight automation there —
 * Google flags the browser as unsafe, VK and Yandex throw a captcha when a
 * login arrives from a new IP, and some accounts need 2FA. A human signs in
 * ONCE through `npm run auth:social`; every later run replays that session and
 * the provider lets it straight through, so the test exercises OUR OAuth
 * callback for real without ever fighting a captcha.
 *
 * These files are effectively access to those accounts — use dedicated test
 * accounts, never personal ones. `.auth/` is git-ignored.
 */
export function socialStateFile(provider: SocialProvider): string {
  return resolve(authDir, `social-${provider}.json`);
}

/** Is there a saved session for this provider? Tests self-skip when there is not. */
export function hasSocialState(provider: SocialProvider): boolean {
  return existsSync(socialStateFile(provider));
}

/**
 * Phone number for the SMS login test. Empty by default so the test self-skips
 * rather than texting an arbitrary number.
 *
 * Note on cost, deliberately surfaced here: prod has real prostor-sms
 * credentials, so each run actually sends an SMS and is billed, and
 * SMS_DAILY_LIMIT caps it at 3 per day. The code itself is read back from
 * Grafana (gateway logs it before sending), so the SMS never has to arrive —
 * but it is still sent and paid for. Hence: no retries on that test.
 */
export const phoneAuth = {
  number: process.env.E2E_PHONE_NUMBER?.trim() || '',
} as const;

/**
 * Bot token for tests/web/auth/methods/telegram-auth.spec.ts, which forges a
 * validly-signed Telegram Mini App `initData` payload to drive api-gateway's
 * real miniapp-auth path (signature check, user creation, session) without a
 * real Telegram client. Must be the SAME token api-gateway itself verifies
 * against — copy it from api-gateway's env.prod: TELEGRAM_BOT_TOKEN. A blank
 * value self-skips that spec.
 */
export const telegramAuth = {
  botToken: process.env.E2E_TELEGRAM_BOT_TOKEN?.trim() || '',
} as const;

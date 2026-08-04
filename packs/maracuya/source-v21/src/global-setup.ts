import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Cookie } from '@playwright/test';
import { auth, authDir, grafana, storageState, tierEmails, urls } from './config';
import { bootstrapGuest, sessionFromToken } from './auth/gateway';
import { apiLoginByEmail } from './auth/session';
import { PAID_TIERS, type PaidTier } from './tiers';

interface Capabilities {
  guestOk: boolean;
  userAuth: boolean;
  adminAuth: boolean;
  tiers: Record<PaidTier, boolean>;
  notes: string[];
}

/**
 * Pre-accept the cookie-consent banner for the web origin. The banner renders a
 * full-page `modal-overlay-safe` layer that intercepts every click, and it can
 * appear after navigation settles — racing any dismiss-on-load helper. Seeding
 * what the app reads on mount (maracuya_web cookieConsent.ts) stops it from ever
 * rendering, for guests and authed tiers alike.
 *
 * Seeded in BOTH formats on purpose, because prod and the frontend repo disagree
 * right now (проверено 2026-07-31):
 *   - `maracuya_cookie_consent` = "v1.a0.m0" — the per-category format the new
 *     banner reads (frontend commit de640255, 2026-07-31). Value is a REFUSAL of
 *     analytics and marketing: the suite never asserts on trackers, and refusing
 *     keeps them from loading at all — fewer sockets per test, which is exactly
 *     what the tester's router was choking on.
 *   - `cookieConsentAccepted` = "true" — the pre-categories flag. The bundle
 *     live on prod still reads ONLY this one, and the new code keeps it as a
 *     migration path, so it has to stay until prod ships the new banner.
 * The new format wins wherever both are present: getCookieConsent() reads the
 * gateway cookie, then this mirror, and only then falls back to the old flag.
 */
const webOrigin = {
  origin: new URL(urls.web).origin,
  localStorage: [
    { name: 'maracuya_cookie_consent', value: 'v1.a0.m0' },
    { name: 'cookieConsentAccepted', value: 'true' },
  ],
};

const EMPTY_STATE = { cookies: [] as Cookie[], origins: [webOrigin] };

async function writeState(path: string, cookies: Cookie[]): Promise<void> {
  await writeFile(path, JSON.stringify({ cookies, origins: [webOrigin] }, null, 2), 'utf8');
}

/** Can the given tier be logged in with the current config (per-test login)? */
function tierLoginPossible(tier: PaidTier): boolean {
  const email = tierEmails[tier];
  if (!email || auth.codeStrategy === 'none') return false;
  if (auth.codeStrategy === 'grafana') return !!grafana.password;
  return true;
}

/** Establish an authenticated generic-user session, or return null if unavailable. */
async function tryUserSession(notes: string[]): Promise<Cookie[] | null> {
  if (auth.accessToken) {
    notes.push('user: using E2E_ACCESS_TOKEN');
    return sessionFromToken(auth.accessToken).cookies;
  }
  if (auth.codeStrategy === 'none') {
    notes.push('user: E2E_CODE_STRATEGY=none — authenticated web tier will skip');
    return null;
  }
  try {
    const res = await apiLoginByEmail(auth.userEmail);
    if (!res) {
      notes.push(`user: no verification code obtained (strategy=${auth.codeStrategy}) — skipping`);
      return null;
    }
    const u = res.user as { id?: string; _id?: string; role?: string };
    const detail = [u.id ?? u._id, u.role && `role ${u.role}`].filter(Boolean).join(', ');
    notes.push(`user: logged in as ${auth.userEmail}${detail ? ` (${detail})` : ''}`);
    return res.cookies;
  } catch (err) {
    notes.push(`user: login failed — ${(err as Error).message}`);
    return null;
  }
}

async function globalSetup(): Promise<void> {
  await mkdir(authDir, { recursive: true });
  const caps: Capabilities = {
    guestOk: false,
    userAuth: false,
    adminAuth: false,
    tiers: { free: false, air: false, plus: false, pro: false },
    notes: [],
  };

  // Guest session — the backbone of the public web tier.
  try {
    const guest = await bootstrapGuest();
    await writeState(storageState.guest, guest.cookies);
    caps.guestOk = guest.cookies.length > 0;
    caps.notes.push(`guest: bootstrapped (${guest.cookies.length} cookie(s))`);
  } catch (err) {
    await writeState(storageState.guest, []);
    caps.notes.push(`guest: bootstrap failed — ${(err as Error).message}`);
  }

  // Authenticated user session (optional). Cookie-injected, used by web-auth.
  const userCookies = await tryUserSession(caps.notes);
  if (userCookies) {
    await writeState(storageState.user, userCookies);
    caps.userAuth = true;
  } else {
    await writeFile(storageState.user, JSON.stringify(EMPTY_STATE, null, 2), 'utf8');
  }

  // Per-tier: the tier projects log in through the UI at the start of EACH test
  // (see fixtures/web requireTierAuth + auth/uiLogin) — a real login sets the
  // SPA's persisted auth state, which a bare cookie cannot. So we only seed the
  // cookie-consent flag here and record whether a per-test login is possible.
  for (const tier of PAID_TIERS) {
    await writeFile(storageState[tier], JSON.stringify(EMPTY_STATE, null, 2), 'utf8');
    const ok = tierLoginPossible(tier);
    caps.tiers[tier] = ok;
    caps.notes.push(
      ok
        ? `tier ${tier}: per-test login as ${tierEmails[tier]}`
        : `tier ${tier}: no E2E_EMAIL_${tier.toUpperCase()} (or code strategy unavailable) — tier will skip`,
    );
  }

  // Admin auth is done per-context by a FRESH login (E2E_ADMIN_EMAIL/PASSWORD →
  // auth/adminAuth.ts), because the gateway rotates refresh tokens; a baked
  // E2E_ADMIN_TOKEN is a fallback only. The storage-state file stays empty; we
  // only record whether admin auth is available this run.
  await writeFile(storageState.admin, JSON.stringify(EMPTY_STATE, null, 2), 'utf8');
  const adminCreds = !!auth.adminEmail && !!auth.adminPassword;
  caps.adminAuth = adminCreds || !!auth.adminToken;
  caps.notes.push(
    adminCreds
      ? 'admin: E2E_ADMIN_EMAIL/PASSWORD present — fresh login each run'
      : auth.adminToken
        ? 'admin: E2E_ADMIN_TOKEN present (fallback)'
        : 'admin: no E2E_ADMIN_EMAIL/PASSWORD — authed admin tier will skip',
  );

  await writeFile(resolve(authDir, 'capabilities.json'), JSON.stringify(caps, null, 2), 'utf8');

  // eslint-disable-next-line no-console
  console.log('\n[e2e global-setup]\n  ' + caps.notes.join('\n  ') + '\n');
}

export default globalSetup;

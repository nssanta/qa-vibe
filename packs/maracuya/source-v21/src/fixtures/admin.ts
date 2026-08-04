import { test as base, expect } from '@playwright/test';
import { blockAnalytics } from '../net';
import { auth } from '../config';
import { capabilities } from '../capabilities';
import { adminCredsPresent, fetchAdminTokens } from '../auth/adminAuth';

/**
 * Admin test fixture. The admin app keeps its access token in memory and its refresh
 * token in sessionStorage["adminRefreshToken"]; on load it calls POST /admin/refresh.
 * We seed that key with a FRESH refresh token obtained by logging in this run
 * (E2E_ADMIN_EMAIL/PASSWORD) — a baked E2E_ADMIN_TOKEN gets rotated/invalidated by
 * the gateway and then /admin/refresh returns 401. E2E_ADMIN_TOKEN is a fallback.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    await blockAnalytics(page);
    let refreshToken = auth.adminToken;
    if (adminCredsPresent()) {
      try {
        refreshToken = (await fetchAdminTokens()).refreshToken;
      } catch {
        /* login failed — fall back to any baked token / seed nothing */
      }
    }
    if (refreshToken) {
      await page.addInitScript((token) => {
        try {
          window.sessionStorage.setItem('adminRefreshToken', token);
        } catch {
          /* sessionStorage unavailable before navigation — ignore */
        }
      }, refreshToken);
    }
    await use(page);
  },
});

export { expect };

/** Skip the current test unless an admin refresh token is available. */
export function requireAdminAuth(): void {
  if (!capabilities().adminAuth) {
    throw new Error('[PRECHECK_ADMIN_AUTH] no admin credentials — check E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD');
  }
}

import type { Page } from '@playwright/test';
import { test, expect } from '../../../../src/fixtures/web';
import { capabilities } from '../../../../src/capabilities';
import { bootstrapGuest } from '../../../../src/auth/gateway';
import { urls } from '../../../../src/config';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Guest bootstrap: POST /users/guest actually raises an anonymous session,
 * rather than just opening the chat page.
 *
 * This file lives under tests/web/auth (methods cluster), so the enclosing
 * `web-auth` project would hand it its own cookie-injected storageState.user
 * — not a guest session. To keep this check meaningful and deterministic
 * regardless of which project actually runs the file, the guest session is
 * raised explicitly, in its own "cold" browser context with no storage state
 * (same trick as the neighbouring email-otp/logout/tariff-session specs).
 */

/** GET /users/me through the gateway, to resolve the fresh session's role. */
async function fetchSessionRole(page: Page): Promise<string | undefined> {
  const meBase = urls.api.replace('/api/v1', '/private/api/v1');
  const res = await page.request.get(`${meBase}/users/me`);
  expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
  const me = (await res.json()) as { role?: string };
  return me.role;
}

test.describe('web · способы входа · создание гостевой сессии', () => {
  test.beforeEach(() => {
    expect(capabilities().guestOk, '[GUEST_BOOTSTRAP_FAILED] global setup has no guest session').toBe(true);
  });

  test('POST /users/guest поднимает настоящую гостевую сессию (роль guest, /chat интерактивен)', async ({ browser }) => {
    const guest = await bootstrapGuest();
    expect(guest.cookies.length, 'bootstrapGuest() returned no session cookie').toBeGreaterThan(0);

    // Own cold context: exercise ONLY the just-raised session, not whatever
    // storageState the enclosing playwright project would otherwise inject.
    const context = await browser.newContext();
    try {
      await context.addCookies(guest.cookies);
      const page = await context.newPage();

      // Signal #1 (API, reliable): a fresh session resolves as guest at the gateway.
      expect(await fetchSessionRole(page)).toBe('guest');

      // Signal #2 (UI): /chat opens, the composer is interactive, and the guest
      // login CTA is visible — not just "the page loaded".
      const app = new WebApp(page);
      await app.gotoChat();
      await app.waitForChatReady();
      await expect(app.composer()).toBeEditable();
      await expect(app.loginCta()).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

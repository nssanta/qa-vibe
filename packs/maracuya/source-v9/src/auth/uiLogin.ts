import { type Page, expect } from '@playwright/test';
import { WebApp } from '../selectors/web';
import { retrieveVerificationCode } from './codeRetriever';

/**
 * Log in through the real web UI and leave the page on an authenticated chat.
 *
 * Drives the actual login flow — enter the email, let the app request a code,
 * read that one-time code back (via the configured strategy, e.g. Grafana), type
 * it into the OTP boxes, and wait for the chat composer. This is invoked at the
 * start of each tier test, so every run verifies login end-to-end and the SPA is
 * authenticated for real (its persisted `userStore` is set) — a plain cookie
 * injection would leave the app booting as a guest.
 *
 * Retries the whole flow once: parallel tests sharing one email can regenerate
 * each other's code between fetch and verify; a fresh attempt requests a new one.
 */
export async function loginViaGrafana(page: Page, email: string): Promise<void> {
  const app = new WebApp(page);
  let lastError: unknown;
  for (let loginAttempt = 0; loginAttempt < 2; loginAttempt += 1) {
    try {
      await app.gotoLogin();
      await app.fillIdentifier(email);
      const requestedAt = Date.now();
      await app.continueButton().click();
      await expect(app.otpStep()).toBeVisible({ timeout: 15_000 });

      const code = await retrieveVerificationCode(email, requestedAt);
      if (!code) {
        throw new Error(`no login code for ${email} obtained (is LOG_LOGIN_CODES live and GRAFANA_PASSWORD set?)`);
      }
      await app.enterOtp(code);
      await app.waitForChatReady();
      // The composer also exists for guests. Force a fresh authenticated
      // bootstrap after OTP: existing accounts occasionally land on a stale
      // guest React store even though the session cookie was already issued.
      for (let hydrateAttempt = 0; hydrateAttempt < 3; hydrateAttempt += 1) {
        if ((await app.loginCta().count()) === 0) return;
        await page.goto('/chat?tab=chats', { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await app.waitForChatReady();
        await page.waitForTimeout(500);
      }
      throw new Error(`OTP login for ${email} left a guest session after rehydration`);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`UI login failed for ${email}: ${(lastError as Error)?.message ?? String(lastError)}`);
}

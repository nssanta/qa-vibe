import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp: the composer's send-only state. `WebApp.sendButton()`
// matches both send|generating; this test needs the send-only element to
// assert the disabled → enabled transition as text is typed.
function sendState(page: Page): Locator {
  return page.locator('[data-state="send"]');
}

/** The SPA's own persisted auth state — what actually gates the UI. */
async function sessionRole(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    try {
      return (
        (JSON.parse(localStorage.getItem('userStore') ?? '{}') as { state?: { user?: { role?: string } } }).state
          ?.user?.role ?? null
      );
    } catch {
      return null;
    }
  });
}

test.describe('web · прочее · сессия переживает перезагрузку', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('авторизованная сессия остаётся активной после F5, композер по-прежнему работает', async ({ page }) => {
    const app = new WebApp(page);

    await expect(app.loginCta()).toHaveCount(0);
    expect(await sessionRole(page)).not.toBe('guest');

    // 'commit' avoids stalling on the SPA bundle here (domcontentloaded only
    // proves the raw HTML parsed); waitForChatReady() below already re-navigates
    // if the composer never shows.
    await page.reload({ waitUntil: 'commit' });
    await app.waitForChatReady();

    await expect(app.loginCta()).toHaveCount(0);
    expect(await sessionRole(page)).not.toBe('guest');

    // "New chat" guarantees a clean composer — on a shared dev account, reload
    // could have landed on someone else's conversation with a stray draft.
    await app.startNewChat();

    // Composer is interactive after reload: an empty field keeps send disabled
    // (canSend=false), typing enables it — without an actual send.
    await expect(sendState(page)).toBeDisabled();
    await app.composer().fill('composer check after reload');
    await expect(sendState(page)).toBeEnabled();
  });
});

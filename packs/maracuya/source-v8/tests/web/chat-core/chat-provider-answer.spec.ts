import { test, expect, requireSpendAllowed } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page, Response } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

/** Wait for the chat-completion request (call BEFORE the send click, await AFTER). */
function waitForChatAskResponse(page: Page, timeoutMs = 60_000): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: timeoutMs },
  );
}

test.describe('web · chat-core · смоук ответа провайдера', () => {
  test.beforeEach(async ({ page }) => {
    requireSpendAllowed(); // exercises a real chat completion (consumes guest quota on prod)
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('модель по умолчанию отвечает непустым сообщением', async ({ page }) => {
    const app = new WebApp(page);

    const askResponse = waitForChatAskResponse(page);
    await app.sendMessage('Ответь одним словом: смоук');
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();

    await expect(page.locator('[data-state="send"]')).toBeVisible({ timeout: 60_000 });

    const replyText = (await lastMessage(page).innerText()).trim();
    expect(replyText.length, 'default-model reply should not be empty').toBeGreaterThan(0);
  });

  // An optional "switch provider and repeat the check" test is deliberately NOT
  // added here: ChatAgentSwitcher.handleSelectBot unconditionally blocks a guest
  // via useGuestGuard (opens the login modal) before any model-selection logic
  // runs — there is no real switch for a guest to exercise. See
  // web.chat-model-switcher → "guest selecting a model opens the login modal
  // instead of switching".
});

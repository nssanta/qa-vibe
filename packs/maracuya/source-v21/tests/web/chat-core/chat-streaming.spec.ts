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

test.describe('web · chat-core · стриминг ответа', () => {
  test.beforeEach(async ({ page }) => {
    requireSpendAllowed(); // exercises a real chat completion (consumes guest quota on prod)
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('композер переключается в generating и обратно в send вокруг реального стриминга', async ({ page }) => {
    const app = new WebApp(page);

    const askResponse = waitForChatAskResponse(page);
    await app.sendMessage('Ответь одним словом: поток');

    // The composer flips to the generating state almost right after the click —
    // check this BEFORE awaiting the network promise, otherwise a short reply
    // can slip through the whole generating window while we wait for the
    // request to resolve.
    await expect(page.locator('[data-state="generating"]')).toBeVisible({ timeout: 15_000 });

    // The request to the orchestrator really went out (sturdier than racing DOM state).
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();

    // Streaming finished — composer is back to send.
    await expect(page.locator('[data-state="send"]')).toBeVisible({ timeout: 60_000 });

    const replyText = (await lastMessage(page).innerText()).trim();
    expect(replyText.length, 'assistant reply should be non-empty once streaming settles').toBeGreaterThan(0);
  });
});

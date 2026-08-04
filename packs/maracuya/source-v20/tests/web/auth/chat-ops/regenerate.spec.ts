import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this regenerate flow, kept local per the port guide.

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await
 * it AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/** Message action button by its tooltip (`data-tooltip-content`), scoped to a message container. */
function messageAction(scope: Locator, tooltip: string): Locator {
  return scope.locator(`[data-tooltip-content="${tooltip}"]`).last();
}

test.describe('web · действия в чате · перегенерация ответа', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('"Перегенерировать" создаёт новый ответ без уведомления об ошибке', async ({ page }) => {
    requireSpendAllowed(); // two real completions (send + regenerate)
    test.setTimeout(120_000);

    const app = new WebApp(page);
    const firstAsk = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await firstAsk;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // Check 1: the last (only) user message has an active "Regenerate" button
    // (MessageActions' isUser branch).
    const messages = messageContainers(page);
    const userMessage = messages.first();
    const regenerateButton = messageAction(userMessage, 'Перегенерировать');
    await expect(regenerateButton).toBeVisible();
    await expect(regenerateButton).toBeEnabled();

    const messageCountBefore = await messages.count();

    // Check 2: the click starts a new ask, generation completes, no error
    // toast, and the reply isn't empty.
    const regenerateAsk = waitForAskResponse(page);
    await regenerateButton.click();
    const regenerateResponse = await regenerateAsk;
    expect(
      regenerateResponse.ok(),
      `POST .../llm/user/chat/ask (regenerate) → ${regenerateResponse.status()}`,
    ).toBeTruthy();

    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    await expect(page.getByText('Не удалось перегенерировать сообщение', { exact: true })).toHaveCount(0);

    // Regeneration replaces the reply in place — the message count must not grow.
    await expect(messages).toHaveCount(messageCountBefore);

    const replyText = (await messages.last().innerText()).trim();
    expect(replyText.length, 'regenerated reply should not be empty').toBeGreaterThan(0);
  });
});

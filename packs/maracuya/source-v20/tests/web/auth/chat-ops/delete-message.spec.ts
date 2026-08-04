import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this delete flow, kept local per the port guide.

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

function lastMessage(page: Page): Locator {
  return messageContainers(page).last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/** Message action button by its tooltip (`data-tooltip-content`), scoped to a message container. */
function messageAction(scope: Locator, tooltip: string): Locator {
  return scope.locator(`[data-tooltip-content="${tooltip}"]`).last();
}

/** "More actions" dropdown item (MoreActionsModal, portal in document.body) by its exact label. */
function moreMenuItem(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true });
}

/** Confirm button inside the delete-message modal (DeleteModal) — scoping to
 *  the overlay tells it apart from the "Удалить" menu item behind it. */
function deleteConfirmButton(page: Page): Locator {
  return page.locator('.modal-overlay-safe').getByRole('button', { name: 'Удалить', exact: true });
}

test.describe('web · действия в чате · удаление сообщения', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('удаление ответа ассистента убирает его из ленты', async ({ page }) => {
    requireSpendAllowed(); // needs a real reply to delete
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await ask;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const messageCountBefore = await messageContainers(page).count();
    const assistantMessage = lastMessage(page);
    const assistantMessageId = await assistantMessage.getAttribute('data-chat-message-id');

    await messageAction(assistantMessage, 'Ещё').click();
    await moreMenuItem(page, 'Удалить').click();

    // DeleteModal: irreversible-action confirmation.
    await expect(page.getByText('Удалить этот ответ навсегда?', { exact: true })).toBeVisible();
    await deleteConfirmButton(page).click();

    await expect(page.getByText('Сообщение успешно удалено', { exact: true })).toBeVisible({ timeout: 10_000 });

    // The deleted message's container is gone from the feed (count -1).
    await expect(messageContainers(page)).toHaveCount(messageCountBefore - 1);
    await expect(page.locator(`[data-chat-message-id="${assistantMessageId}"]`)).toHaveCount(0);
  });
});

import { test, expect, requireSpendAllowed } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page, Response } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

function lastMessage(page: Page): Locator {
  return messageContainers(page).last();
}

function costBreakdownButton(page: Page): Locator {
  return page.locator('[data-tooltip-content="Разбивка стоимости"]').last();
}

function costBreakdownTotal(page: Page): Locator {
  return page.getByText('Итого', { exact: true });
}

/** Wait for the chat-completion request (call BEFORE the send click, await AFTER). */
function waitForChatAskResponse(page: Page, timeoutMs = 60_000): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: timeoutMs },
  );
}

test.describe('web · chat-core · новый чат и отправка сообщения', () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('"Новый чат" сбрасывает композер — либо предлагает войти, если гость уже использовал свой единственный диалог', async ({
    page,
  }) => {
    // Real product behavior (ChatPage/index.tsx handleCreateChat): a guest may
    // have only one dialog. If it was already created (e.g. by an earlier test
    // in this same run — storageState.guest is shared across the whole suite),
    // clicking "New chat" does NOT reset the composer, it opens the login modal
    // ("Sign in") instead. If no dialog exists yet, the composer really does
    // clear. Both outcomes are expected product behavior — assert whichever one
    // actually happened.
    const app = new WebApp(page);
    const draft = 'draft that should either disappear or stay untouched';
    await app.composer().click();
    await app.composer().fill(draft);

    await app.newChatButton().click();

    const authModalTitle = page.getByText('Войдите', { exact: true });
    if (await authModalTitle.isVisible({ timeout: 3_000 }).catch(() => false)) {
      // Guest already used their single available dialog.
      await expect(app.composer()).toHaveValue(draft);
      await page.getByRole('button', { name: 'Отмена' }).click();
      await expect(authModalTitle).toBeHidden();
    } else {
      // Guest's first "new chat" this run — the composer really resets.
      await expect(app.composer()).toHaveValue('');
      await expect(page.locator('[data-state="send"]')).toBeDisabled();
    }

    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
  });

  test('гость отправляет сообщение и получает ответ ассистента', async ({ page }) => {
    requireSpendAllowed(); // sends a real message and consumes guest quota on prod
    const app = new WebApp(page);

    const messagesBefore = await messageContainers(page).count();

    const askResponse = waitForChatAskResponse(page);
    await app.sendMessage('Ответь одним словом: старт');
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();

    // The composer returns to the "send" state once streaming ends.
    await expect(page.locator('[data-state="send"]')).toBeVisible({ timeout: 60_000 });

    // A new message container appeared (the assistant reply) with non-empty text.
    await expect(async () => {
      expect(await messageContainers(page).count()).toBeGreaterThan(messagesBefore);
    }).toPass({ timeout: 15_000 });
    const replyText = (await lastMessage(page).innerText()).trim();
    expect(replyText.length, 'assistant reply should not be empty').toBeGreaterThan(0);

    // Cost breakdown: the button on the message opens a popup with the total.
    const billingButton = costBreakdownButton(page);
    if (await billingButton.isVisible().catch(() => false)) {
      await billingButton.click();
      await expect(costBreakdownTotal(page)).toBeVisible({ timeout: 10_000 });
    } else {
      test.info().annotations.push({
        type: 'note',
        description: 'Cost breakdown button not found on the message — not available to guests in this build.',
      });
    }
  });
});

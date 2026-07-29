import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';

// Not in WebApp — needed only by this reply/copy flow, kept local per the port guide.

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

/** The composer shell (input + reply-quote block + tool toggles) — the reply
 *  quote (sender name + text) renders inside it after "Reply" is clicked. */
function composerShell(page: Page): Locator {
  return page.locator('.om-inputshell');
}

test.describe('web · действия в чате · цитирование ответа и копирование сообщения', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('"Ответить" вставляет цитату в поле ввода, отправка с ней работает', async ({ page }) => {
    requireSpendAllowed(); // two real completions (send + reply-with-quote)
    test.setTimeout(120_000);

    const app = new WebApp(page);
    const firstAsk = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await firstAsk;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const assistantMessage = lastMessage(page);
    // The last non-empty line of the message container is the reply text
    // itself (line 1 is the bot name, then the elapsed-time stopwatch) — used
    // as the marker that should show up in the composer as the quote.
    const assistantLines = (await assistantMessage.innerText())
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const assistantReplySnippet = assistantLines[assistantLines.length - 1];
    expect(assistantReplySnippet?.length ?? 0).toBeGreaterThan(0);

    await messageAction(assistantMessage, 'Ещё').click();
    await moreMenuItem(page, 'Ответить').click();

    // The quote (sender name + text) appeared in the composer.
    await expect(composerShell(page)).toContainText(assistantReplySnippet!);

    const messages = messageContainers(page);
    const messageCountBefore = await messages.count();
    const replyAsk = waitForAskResponse(page);
    await app.sendMessage('Ок, коротко');
    const replyResponse = await replyAsk;
    expect(replyResponse.ok(), `POST .../llm/user/chat/ask (reply) → ${replyResponse.status()}`).toBeTruthy();
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // Sending with a quote created a new message pair (user + assistant).
    await expect(messages).toHaveCount(messageCountBefore + 2);
    // The quote disappeared from the composer after sending.
    await expect(composerShell(page)).not.toContainText(assistantReplySnippet!);
  });

  test('"Копировать" на сообщении кликается без ошибок и показывает уведомление об успехе', async ({ page }) => {
    requireSpendAllowed(); // needs a real reply to copy
    test.setTimeout(90_000);
    // The shared authed page lives in its own context created by the `authed`
    // worker fixture (fixtures/authedWeb) — the `context` fixture here does
    // NOT point at it, so grant on `page.context()` instead of `context`.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: urls.web });

    const app = new WebApp(page);
    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await ask;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const assistantMessage = lastMessage(page);
    await messageAction(assistantMessage, 'Копировать').click();

    await expect(page.getByText('Сообщение скопировано в буфер', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Не удалось скопировать сообщение', { exact: true })).toHaveCount(0);
  });
});

/**
 * Editing an assistant reply in place: EditResponseModal overwrites the
 * message's stored content via a plain PATCH, without triggering a new
 * generation, and the new text survives a full page reload.
 */
import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this edit-response flow, kept local per the
// port guide (mirrors delete-message.spec.ts / regenerate.spec.ts / reply-copy.spec.ts).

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

/**
 * Wait for the PATCH that EditResponseModal's save triggers
 * (PATCH /conversations/:id/messages/:message_id, MessageActions.handleUpdateMessage).
 * Call BEFORE the save click, await it AFTER — same rule as waitForAskResponse.
 * Matched on the message id only (not the conversation id), since the id
 * is already unique enough and this file has no need to read the current
 * conversation id out of the SPA's persisted store.
 */
function waitForUpdateMessageResponse(page: Page, messageId: string): Promise<Response> {
  return page.waitForResponse(
    (res) =>
      res.request().method() === 'PATCH' &&
      new RegExp(`/conversations/[^/]+/messages/${messageId}$`).test(new URL(res.url()).pathname),
    { timeout: 20_000 },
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

/** The response-edit modal (EditResponseModal, portal in document.body), scoped
 *  by its title so it is never confused with another `.modal-overlay-safe`
 *  overlay (e.g. DeleteModal) that might be present. */
function editResponseModal(page: Page): Locator {
  return page.locator('.modal-overlay-safe').filter({ hasText: 'Редактировать ответ' });
}

test.describe('web · действия в чате · редактирование ответа ассистента', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('редактирование ответа ассистента сохраняется', async ({ page }) => {
    requireSpendAllowed(); // needs a real assistant reply to edit
    test.setTimeout(150_000);

    const app = new WebApp(page);
    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await ask;
    // 120s, not 30s: even "answer in one word" goes through a real model on live
    // prod, and a slow provider run overshot 30s in a full-suite run (the test
    // then passed on retry — a timeout too tight for prod, not a product fault).
    // Sibling specs budget 60-90s for a reply to settle; this waits longer still
    // because the edit steps after it are cheap, so a generous wait costs nothing
    // when the model is quick.
    await expect(
      generatingState(page),
      'генерация ответа должна завершиться (data-state="generating" должен исчезнуть) перед началом редактирования',
    ).toHaveCount(0, { timeout: 120_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const messages = messageContainers(page);
    const messageCountBefore = await messages.count();
    const assistantMessage = lastMessage(page);
    const assistantMessageId = await assistantMessage.getAttribute('data-chat-message-id');
    expect(assistantMessageId, 'у ответа ассистента должен быть атрибут data-chat-message-id').toBeTruthy();

    await messageAction(assistantMessage, 'Ещё').click();
    await moreMenuItem(page, 'Редактировать').click();

    // Make sure this is really the response-edit modal, not some other overlay
    // (checking the result of the click, not just that the click "went through").
    await expect(
      page.getByRole('heading', { name: 'Редактировать ответ', exact: true }),
      'после клика по «Редактировать» должна открыться модалка с заголовком «Редактировать ответ»',
    ).toBeVisible({ timeout: 10_000 });

    const modal = editResponseModal(page);
    const newText = `e2e edit response ${Date.now()}`;
    await modal.locator('textarea').fill(newText);

    // Registered BEFORE the click, awaited AFTER — same rule as waitForAskResponse.
    const patchResponse = waitForUpdateMessageResponse(page, assistantMessageId!);
    await modal.getByRole('button', { name: 'Сохранить', exact: true }).click();
    const updateResponse = await patchResponse;
    expect(
      updateResponse.ok(),
      `сохранение через PATCH /conversations/:id/messages/:message_id должно пройти успешно → ${updateResponse.status()}`,
    ).toBeTruthy();

    await expect(
      page.getByText('Сообщение успешно обновлено', { exact: true }),
      'после сохранения должен показаться тост об успешном обновлении сообщения',
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      modal,
      'модалка редактирования ответа должна закрыться после успешного сохранения',
    ).toHaveCount(0, { timeout: 10_000 });

    // The product claims a plain overwrite, not a regenerate — no new
    // generation should have started as a side effect of saving the edit.
    await expect(
      generatingState(page),
      'после сохранения правки НЕ должна запускаться новая генерация — [data-state="generating"] не должен появляться',
    ).toHaveCount(0);

    const editedMessage = page.locator(`[data-chat-message-id="${assistantMessageId}"]`);
    await expect(
      editedMessage,
      'в ленте должен отображаться новый текст ответа сразу после сохранения',
    ).toContainText(newText, { timeout: 10_000 });
    // Together with the exact-new-text check above (a regenerate would produce
    // different, LLM-generated content, never this literal timestamped string),
    // an unchanged message count confirms the edit replaced the reply in place
    // instead of triggering a regenerate that appended/replaced it.
    await expect(
      messages,
      'редактирование ответа не должно менять количество сообщений в ленте (перегенерация не должна запускаться)',
    ).toHaveCount(messageCountBefore);

    // Persistence: a full reload must show the edited text, not the original —
    // proves the PATCH really persisted server-side, not just in local state.
    await app.robustReload(app.composer());
    await expect(
      page.locator(`[data-chat-message-id="${assistantMessageId}"]`),
      'после перезагрузки страницы и повторного открытия чата отредактированный текст ответа должен сохраниться',
    ).toContainText(newText, { timeout: 20_000 });
  });
});

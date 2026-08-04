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

  /**
   * Повторная перегенерация во время генерации. Заказано тестировщиком
   * 2026-08-04: «Повторный Regenerate во время генерации невозможен».
   *
   * Как продукт это делает (MessagesArea.tsx, проверено по прод-ветке
   * origin/main 2026-08-04): кнопку НЕ гасят через `disabled`, а вообще не
   * рендерят — `isRegenerableUserMessage={!isGenerating && regenerableMessageIds
   * .has(...)}`, а `MessageActions` показывает кнопку только при наличии
   * колбэка `onRegenerate`. Поэтому проверять `toBeDisabled()` здесь нельзя: на
   * полностью здоровом продукте такой assert просто ложный. Правильная проверка
   * — кнопки нет в ленте, пока идёт генерация, и она возвращается после.
   *
   * Второй факт из того же кода: `regenerableMessageIds` содержит только
   * ПОСЛЕДНЕЕ сообщение пользователя, у которого уже есть готовый ответ, — то
   * есть перегенерировать можно лишь последний ход. Отсюда проверка «после
   * генерации кнопка ровно одна».
   */
  test('во время генерации кнопка "Перегенерировать" недоступна и возвращается после', async ({ page }) => {
    requireSpendAllowed(); // два реальных обращения к модели: первый ответ и перегенерация
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const firstAsk = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    await firstAsk;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 60_000 });
    await app.assertDailyLimitNotReached();

    const allRegenerateButtons = page.locator('[data-tooltip-content="Перегенерировать"]');
    await expect(
      allRegenerateButtons,
      'после готового ответа кнопка «Перегенерировать» должна быть ровно у одного (последнего) сообщения пользователя',
    ).toHaveCount(1);

    // Запускаем перегенерацию и, пока она идёт, проверяем, что повторить её
    // нечем: кнопка исчезла из всей ленты.
    const regenerateAsk = waitForAskResponse(page);
    await allRegenerateButtons.first().click();
    await expect(
      generatingState(page),
      'после клика по «Перегенерировать» композер должен перейти в [data-state="generating"]',
    ).toBeVisible({ timeout: 30_000 });
    expect((await regenerateAsk).ok(), 'запрос перегенерации должен пройти успешно').toBeTruthy();

    await expect(
      allRegenerateButtons,
      'пока идёт генерация, кнопки «Перегенерировать» в ленте быть не должно — продукт её не гасит, а убирает ' +
        '(см. описание теста)',
    ).toHaveCount(0);

    // И после завершения она возвращается — ровно одна, у последнего хода.
    await expect(generatingState(page), 'перегенерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();
    await expect(
      allRegenerateButtons,
      'после завершения генерации кнопка «Перегенерировать» должна снова быть доступна — и только у последнего хода',
    ).toHaveCount(1, { timeout: 30_000 });
  });
});

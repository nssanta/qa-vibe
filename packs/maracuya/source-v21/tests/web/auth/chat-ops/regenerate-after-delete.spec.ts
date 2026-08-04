import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Повторная генерация после удаления ответа ассистента. Заказано тестировщиком
 * 2026-08-04: «После удаления сообщения ассистента повторная генерация работает
 * без ошибок».
 *
 * ⚠ ОЖИДАНИЕ ЗАКАЗЧИКА vs ФАКТ ПРОДУКТА (проверено 2026-08-04 по прод-ветке
 * maracuya_web origin/main):
 *   - ОЖИДАНИЕ: удалил неудачный ответ — нажал «Перегенерировать» у своего
 *     вопроса и получил новый ответ.
 *   - ФАКТ: сценарий недостижим. `regenerableMessageIds` (MessagesArea.tsx)
 *     включает сообщение пользователя ТОЛЬКО если после него есть готовый ответ
 *     ассистента. Удаляя ответ, пользователь одновременно теряет и кнопку
 *     «Перегенерировать» — она не гаснет, а вообще не рендерится. Прямой вызов
 *     обработчика при пустой группе ответов возвращает ошибку «Не удалось
 *     перегенерировать сообщение».
 *
 * Тест написан ПО ОЖИДАНИЮ ЗАКАЗЧИКА (решение владельца 2026-08-04) и сегодня
 * КРАСНЫЙ: он падает на шаге «после удаления ответа кнопка перегенерации должна
 * остаться доступной». Это сигнал фронту, а не поломка набора — единственный
 * рабочий выход для пользователя сейчас — удалить и свой вопрос и спросить
 * заново.
 *
 * ⚠ Ожидание кнопки после удаления специально КОРОТКОЕ (8 секунд вместо
 * стандартных 20/180): пока поведения нет, тест падает в каждом прогоне и ещё
 * дважды на ретраях, и дефолтные таймауты просто жгли бы время тестировщика.
 */

const REGENERATE_LOOKUP_TIMEOUT_MS = 8_000;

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

/** Кнопка действия сообщения по тултипу, в границах одного сообщения. */
function messageAction(scope: Locator, tooltip: string): Locator {
  return scope.locator(`[data-tooltip-content="${tooltip}"]`).last();
}

/** Пункт меню «Ещё» (MoreActionsModal — портал в body). */
function moreMenuItem(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true });
}

/** Подтверждение удаления внутри модалки — отличает её от пункта меню за ней. */
function deleteConfirmButton(page: Page): Locator {
  return page.locator('.modal-overlay-safe').getByRole('button', { name: 'Удалить', exact: true });
}

test.describe('web · действия в чате · перегенерация после удаления ответа', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.startNewChat();
  });

  test('после удаления ответа ассистента перегенерация проходит без ошибок', async ({ page }) => {
    requireSpendAllowed(); // первый ответ, который удаляем, и второй — перегенерированный
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const marker = `e2e-regen-del-${Date.now()}`;

    // 1. Обычный ход: вопрос и ответ.
    const ask = waitForAskResponse(page);
    await app.sendMessage(`Ответь одним словом: море. ${marker}`);
    expect((await ask).ok(), 'первый запрос генерации должен пройти успешно').toBeTruthy();
    await expect(generatingState(page), 'первая генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();

    const countBefore = await messageContainers(page).count();
    const assistantMessage = messageContainers(page).last();
    const assistantMessageId = await assistantMessage.getAttribute('data-chat-message-id');

    // 2. Удаляем ответ ассистента — путь тот же, что в delete-message.spec.ts.
    await messageAction(assistantMessage, 'Ещё').click();
    await moreMenuItem(page, 'Удалить').click();
    await expect(
      page.getByText('Удалить этот ответ навсегда?', { exact: true }),
      'должно появиться подтверждение удаления ответа',
    ).toBeVisible({ timeout: 15_000 });
    await deleteConfirmButton(page).click();

    await expect(
      page.locator(`[data-chat-message-id="${assistantMessageId}"]`),
      'удалённый ответ должен исчезнуть из ленты',
    ).toHaveCount(0, { timeout: 20_000 });
    await expect(messageContainers(page), 'в ленте должно остаться только сообщение пользователя').toHaveCount(
      countBefore - 1,
    );

    // 3. И вот главное: перегенерация должна остаться доступной.
    const ownMessage = messageContainers(page).filter({ hasText: marker }).last();
    await ownMessage.hover();
    const regenerateButton = messageAction(ownMessage, 'Перегенерировать');
    const regenerateAvailable = await regenerateButton
      .waitFor({ state: 'visible', timeout: REGENERATE_LOOKUP_TIMEOUT_MS })
      .then(() => true)
      .catch(() => false);

    expect(
      regenerateAvailable,
      'после удаления ответа ассистента кнопка «Перегенерировать» у своего вопроса должна остаться доступной. ' +
        'На проде 2026-08-04 она исчезает вместе с удалённым ответом: regenerableMessageIds (MessagesArea.tsx) ' +
        'требует готового ответа ПОСЛЕ сообщения пользователя, поэтому сценарий «удалил плохой ответ → ' +
        'перегенерировал» тупиковый. Шаг красный по отсутствию поведения, а не из-за набора',
    ).toBe(true);

    // ── Ниже — сама перегенерация; заработает, когда кнопку оставят ──────────
    const regenerateAsk = waitForAskResponse(page);
    await regenerateButton.click();
    expect((await regenerateAsk).ok(), 'запрос перегенерации должен пройти успешно').toBeTruthy();
    await expect(generatingState(page), 'перегенерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();

    await expect(
      page.getByText('Не удалось перегенерировать сообщение', { exact: true }),
      'уведомления об ошибке перегенерации быть не должно',
    ).toHaveCount(0);
    await expect(
      messageContainers(page),
      'в ленте снова должны быть вопрос и новый ответ ассистента',
    ).toHaveCount(countBefore, { timeout: 30_000 });
    const newAnswer = (await messageContainers(page).last().innerText()).trim();
    expect(newAnswer.length, 'новый ответ ассистента не должен быть пустым').toBeGreaterThan(0);
  });
});

import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Правка своего последнего сообщения. Заказано тестировщиком 2026-08-04:
 * «Пользователь может отредактировать своё последнее сообщение, после чего ответ
 * ассистента обновляется корректно».
 *
 * ⚠ ОЖИДАНИЕ ЗАКАЗЧИКА vs ФАКТ ПРОДУКТА (проверено 2026-08-04 по прод-ветке
 * maracuya_web origin/main и на живом проде):
 *   - ОЖИДАНИЕ: у своего сообщения есть правка, после сохранения ответ
 *     ассистента перегенерируется под новый текст.
 *   - ФАКТ: такой функции в продукте НЕТ. `MessageActions.tsx`, ветка
 *     `isUser === true`, отдаёт ровно две кнопки — «Перегенерировать» и
 *     «Копировать». Меню «Ещё» (`MoreActionsModal`, где живёт «Редактировать»)
 *     рендерится только для ответа АССИСТЕНТА, и правка ответа
 *     (`PATCH /conversations/{cid}/messages/{mid}`) перезаписывает текст без
 *     новой генерации — это отдельный сценарий, он уже покрыт
 *     chat-ops/edit-response.spec.ts. На живом проде в ленте нет ни одной кнопки
 *     «Редактировать» у сообщения пользователя.
 *
 * Тест написан ПО ОЖИДАНИЮ ЗАКАЗЧИКА (решение владельца 2026-08-04) и сегодня
 * КРАСНЫЙ. Это сигнал фронту об отсутствующей функции, а не поломка набора:
 * когда правку своего сообщения сделают, тест позеленеет без изменений.
 *
 * ⚠ Ожидание кнопки правки специально КОРОТКОЕ (8 секунд вместо стандартных
 * 20/180): пока функции нет, тест падает при каждом прогоне и ещё дважды на
 * ретраях, и дефолтные таймауты съедали бы минуты у тестировщика на каждом
 * прогоне.
 */

const EDIT_LOOKUP_TIMEOUT_MS = 8_000;

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

/** Видимый текст ответа без служебных строк интерфейса (метка модели, таймер). */
function replyText(bubbleText: string): string {
  return bubbleText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^\d+:\d+$/.test(line))
    .filter((line) => !/^(размышления|изображение доступно)/i.test(line))
    .filter((line) => !/^(pro|plus|air|free)\b/i.test(line))
    .join(' ')
    .trim();
}

test.describe('web · действия в чате · правка своего сообщения', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.startNewChat();
  });

  test('правка своего последнего сообщения обновляет ответ ассистента', async ({ page }) => {
    requireSpendAllowed(); // нужен реальный ответ, который потом должен обновиться
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const marker = `e2e-edit-${Date.now()}`;

    const ask = waitForAskResponse(page);
    await app.sendMessage(`Ответь одним словом: море. ${marker}`);
    expect((await ask).ok(), 'первый запрос генерации должен пройти успешно').toBeTruthy();
    await expect(generatingState(page), 'первая генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();

    const ownMessage = messageContainers(page).filter({ hasText: marker }).last();
    await expect(ownMessage, 'отправленное сообщение должно быть в ленте').toBeVisible({ timeout: 20_000 });
    const answerBefore = replyText(await messageContainers(page).last().innerText());

    // ── Ищем способ отредактировать СВОЁ сообщение ───────────────────────────
    // Два возможных пути в интерфейсе: отдельная кнопка у сообщения и пункт в
    // меню «Ещё». Проверяем оба, чтобы тест позеленел при любой из реализаций.
    const directEdit = ownMessage.locator('[data-tooltip-content="Редактировать"]');
    const moreButton = ownMessage.locator('[data-tooltip-content="Ещё"]');

    await ownMessage.hover();
    const hasDirectEdit = await directEdit
      .first()
      .waitFor({ state: 'visible', timeout: EDIT_LOOKUP_TIMEOUT_MS })
      .then(() => true)
      .catch(() => false);

    let editEntry: Locator | null = hasDirectEdit ? directEdit.first() : null;

    if (!editEntry) {
      const hasMore = await moreButton
        .first()
        .waitFor({ state: 'visible', timeout: EDIT_LOOKUP_TIMEOUT_MS })
        .then(() => true)
        .catch(() => false);
      if (hasMore) {
        await moreButton.first().click();
        const menuEdit = page.getByText('Редактировать', { exact: true });
        const hasMenuEdit = await menuEdit
          .first()
          .waitFor({ state: 'visible', timeout: EDIT_LOOKUP_TIMEOUT_MS })
          .then(() => true)
          .catch(() => false);
        if (hasMenuEdit) editEntry = menuEdit.first();
      }
    }

    expect(
      editEntry,
      'у своего последнего сообщения должен быть способ его отредактировать (кнопка «Редактировать» или пункт ' +
        'меню «Ещё»). На проде 2026-08-04 у сообщения пользователя есть только «Перегенерировать» и «Копировать» ' +
        '(MessageActions.tsx, ветка isUser), а меню «Ещё» рендерится лишь у ответа ассистента — функции правки ' +
        'своего сообщения в продукте нет. Шаг красный по отсутствию функции, а не из-за набора',
    ).not.toBeNull();

    // ── Ниже — проверка самой правки; заработает, когда функцию сделают ──────
    await editEntry!.click();

    const editor = page.locator('textarea:visible').last();
    await expect(editor, 'должно открыться поле правки сообщения').toBeVisible({ timeout: 15_000 });
    const editedText = `Ответь одним словом: горы. ${marker}`;
    await editor.fill(editedText);

    // Правка последнего вопроса обязана привести к НОВОЙ генерации ответа.
    const regenerateAsk = waitForAskResponse(page);
    await page.getByRole('button', { name: /^(Сохранить|Отправить)$/ }).last().click();
    expect(
      (await regenerateAsk).ok(),
      'после сохранения правки должен уйти новый запрос генерации — иначе ответ ассистента не обновится',
    ).toBeTruthy();
    await expect(generatingState(page), 'повторная генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();

    await expect(
      messageContainers(page).filter({ hasText: editedText }).last(),
      'в ленте должен остаться отредактированный текст сообщения',
    ).toBeVisible({ timeout: 20_000 });

    await expect
      .poll(async () => replyText(await messageContainers(page).last().innerText()), {
        message: 'ответ ассистента должен обновиться под отредактированный вопрос',
        timeout: 60_000,
      })
      .not.toBe(answerBefore);
  });
});

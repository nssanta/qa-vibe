import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Незавершённая генерация переживает перезагрузку страницы. Заказано
 * тестировщиком 2026-08-03, ожидаемое поведение согласовано с ним же: F5
 * посреди ответа — ответ догенерируется на СЕРВЕРЕ и после перезагрузки виден
 * целиком. Не «обрезался, но чат живой», а именно целиком.
 *
 * Здесь же жил тест про переключение модели посреди ответа — снят по просьбе
 * тестировщика 2026-08-03. Он исходил из неверного ожидания: я замерял
 * состояние переключателя уже ПОСЛЕ конца стрима и решил, что переключение не
 * блокируется. Замеры во время генерации показывают обратное — кнопка
 * переключателя `disabled` всё время стрима и снова активна после него, то есть
 * продукт запрет уже реализовал.
 *
 * Тест тратит реальную генерацию, поэтому под `requireSpendAllowed()`.
 */

/** Длинный ответ нужен, чтобы успеть вмешаться в середине стрима. */
const LONG_PROMPT =
  'Подробно, шагами и с примерами, объясни, как работает двигатель внутреннего сгорания. ' +
  'Не меньше десяти абзацев, каждый абзац — отдельная мысль.';

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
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

test.describe('web · действия в чате · устойчивость генерации', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.startNewChat();
  });

  test('после F5 посреди генерации ответ догенерируется и виден целиком', async ({ page }) => {
    requireSpendAllowed();
    test.setTimeout(420_000);

    const app = new WebApp(page);
    const ask = waitForAskResponse(page);
    await app.sendMessage(LONG_PROMPT);
    await expect(
      generatingState(page),
      'композер должен перейти в [data-state="generating"] — иначе перезагружать нечего',
    ).toBeVisible({ timeout: 30_000 });
    expect((await ask).ok(), 'запрос генерации должен пройти успешно').toBeTruthy();
    await app.assertDailyLimitNotReached();

    // Даём стриму начаться, но НЕ дожидаемся конца: смысл теста — перезагрузка
    // ровно посреди ответа.
    await page.waitForTimeout(3000);
    const textBeforeReload = replyText(await lastMessage(page).innerText());

    await app.robustReload(app.composer());

    // После перезагрузки ответ должен дойти: либо он уже готов на сервере, либо
    // страница подхватывает продолжающийся стрим — оба случая законны, важен
    // результат. Поэтому ждём именно окончания генерации, если она видна.
    await generatingState(page)
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => expect(generatingState(page)).toHaveCount(0, { timeout: 300_000 }))
      .catch(() => undefined);

    // Ответ целиком: текста должно стать заметно больше, чем было в момент
    // перезагрузки, и он должен выглядеть завершённым абзацем, а не обрывком на
    // полуслове. Порог по длине — грубый, но именно он отличает «догенерировался»
    // от «остался обрубок».
    await expect
      .poll(async () => replyText(await lastMessage(page).innerText()).length, {
        message:
          `после F5 ответ должен догенерироваться на сервере и появиться целиком ` +
          `(на момент перезагрузки было ${textBeforeReload.length} символов)`,
        timeout: 300_000,
      })
      .toBeGreaterThan(Math.max(textBeforeReload.length + 200, 600));

    const finalText = replyText(await lastMessage(page).innerText());
    expect(
      finalText.slice(-1),
      `ответ должен выглядеть завершённым, а он оканчивается на "${finalText.slice(-40)}"`,
    ).toMatch(/[.!?»)\]:;»"]|\d/);
  });
});

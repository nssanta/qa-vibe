import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Повреждённый PDF не должен ломать чат. Заказано тестировщиком 2026-08-03,
 * ожидание согласовано с ним же: модель обязана ОТВЕТИТЬ текстом, что читать
 * нечего, а не грузить ответ бесконечно.
 *
 * Что считается нормой (подтверждено на живом проде 2026-08-03): файл
 * загружается (бэкенд формат не проверяет), генерация завершается за считаные
 * секунды, и в ответе прямо сказано, что содержимого нет — живой ответ был
 * «В данном файле ничего не написано, он пуст». Формулировку «не удалось
 * прочитать файл» продукт не даёт, и тестировщик решил считать текущий ответ
 * правильным, поэтому тест принимает оба варианта смысла: «пусто» и «не
 * читается».
 *
 * Главная проверяемая вещь — не текст, а отсутствие зависания: ответ должен
 * прийти, и чат после этого должен остаться рабочим.
 */

/** PDF-заголовок, дальше — мусор: файл в принципе не распарсить. */
function brokenPdf(): Buffer {
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n', 'ascii'),
    Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 37) % 256)),
  ]);
}

/** Ответ по смыслу: «пусто» ИЛИ «не получилось прочитать». */
const NOTHING_TO_READ =
  /(пуст|ничего не (написано|содержит)|нет (текста|содержимого|данных)|не (удалось|получилось|могу|смог).{0,30}(прочитать|распознать|извлечь|открыть)|повреж|не является|некорректн)/i;

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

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

test.describe('web · вложения · повреждённый файл', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.startNewChat();
  });

  test('повреждённый PDF не подвешивает чат: приходит внятный ответ', async ({ page }) => {
    requireSpendAllowed(); // реальный ответ модели по приложенному файлу
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const fileName = 'e2e-broken.pdf';

    const upload = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
      { timeout: 60_000 },
    );
    await app.chatFileInput().setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: brokenPdf() });
    const uploadResponse = await upload;
    expect(
      uploadResponse.ok(),
      `битый PDF всё равно должен загрузиться (формат бэкенд не валидирует) → ${uploadResponse.status()}`,
    ).toBeTruthy();

    const sendButton = page.locator('[data-state="send"]');
    await app.composer().click();
    await app.composer().fill('Что написано в этом файле? Перескажи кратко.');
    await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
      timeout: 60_000,
    });
    await sendButton.click();

    // 1. Никакого зависания: генерация обязана завершиться. Это и есть главное
    // требование — «а не бесконечно грузить ответ».
    await generatingState(page).waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
    await expect(
      generatingState(page),
      'ответ по повреждённому файлу должен завершиться, а не грузиться бесконечно',
    ).toHaveCount(0, { timeout: 240_000 });
    await app.assertDailyLimitNotReached();

    // 2. Ответ по смыслу: содержимого нет / файл не читается.
    await expect
      .poll(async () => replyText(await lastMessage(page).innerText()), {
        message: 'в ответе должно быть сказано, что читать нечего',
        timeout: 60_000,
      })
      .toMatch(NOTHING_TO_READ);

    // 3. Чат остался рабочим — композер принимает ввод, и кнопка отправки снова
    // активна. Проверять её при ПУСТОМ композере нельзя: она и должна быть
    // неактивной, пока нечего отправлять — на этом тест краснел зря.
    await expect(app.composer(), 'после повреждённого файла чат должен остаться рабочим').toBeVisible();
    await app.composer().click();
    await app.composer().fill('Проверка, что чат жив.');
    await expect(
      sendButton,
      'после повреждённого файла композер должен снова принимать ввод и разрешать отправку',
    ).toBeEnabled({ timeout: 30_000 });
  });
});

import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiPost, apiDelete } from '../../../../src/inPageApi';

/**
 * Очень длинное имя чата не должно ломать сайдбар. Заказано тестировщиком
 * 2026-08-03; формулировка «корректно отображается» разложена на три
 * проверяемых свойства, подтверждённых на живом проде того же дня:
 *
 *   1. имя обрезается, а не переносится: `text-overflow: ellipsis` при
 *      `white-space: nowrap` и `overflow: hidden` (реальная ширина текста была
 *      1724px против видимых 227px);
 *   2. строка не вылезает за панель — иначе разъезжается вся боковая колонка
 *      (строка 307px внутри панели 319px);
 *   3. в списке при этом стоит именно наше имя, а не пустая строка и не
 *      подстановка «New chat».
 *
 * Диалог создаётся через API: имя в 200+ символов через интерфейс не набрать
 * (поле переименования ограничено), а проверяем мы отображение, а не ввод.
 * Инференса нет, сообщения не отправляются — `--allow-spend` не нужен.
 */

const TITLE_PREFIX = 'e2e-long-title-';

interface ConversationResp {
  conversation_id?: string;
}

function chatRows(page: Page) {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

test.describe('web · список чатов · очень длинное название', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('длинное название обрезается и не разъезжает сайдбар', async ({ page }) => {
    const app = new WebApp(page);
    // 200+ символов без пробелов: пробелы дали бы браузеру законную точку
    // переноса, и тест перестал бы проверять именно обрезку.
    const longTitle = `${TITLE_PREFIX}${'абвгдежзийклмноп'.repeat(12)}-конец`;
    expect(longTitle.length, 'имя должно быть заведомо длиннее ширины панели').toBeGreaterThan(150);

    const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, {
      topic: longTitle,
      bots: [],
    });
    expect(created.ok, `POST /conversations → ${created.status}`).toBeTruthy();
    const conversationId = created.json?.conversation_id ?? '';
    expect(conversationId, 'conversation_id создан').toBeTruthy();

    try {
      await app.robustGoto('/chat?tab=chats');
      await app.waitForChatReady();

      const row = chatRows(page).filter({ hasText: TITLE_PREFIX }).first();
      await expect(row, 'чат с длинным именем должен появиться в списке').toBeVisible({ timeout: 20_000 });

      // 1. Обрезка, а не перенос.
      const title = row.locator('.mc-srow-title').first();
      const layout = await title.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          overflow: style.overflow,
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      });
      expect(layout.whiteSpace, 'заголовок не должен переноситься на вторую строку').toMatch(/nowrap/);
      expect(layout.overflow, 'лишний текст должен скрываться').toMatch(/hidden/);
      expect(layout.textOverflow, 'обрезка должна показываться многоточием').toBe('ellipsis');
      expect(
        layout.scrollWidth,
        `текст должен быть шире видимой области, иначе имя не длинное (scroll=${layout.scrollWidth}, client=${layout.clientWidth})`,
      ).toBeGreaterThan(layout.clientWidth);

      // 2. Строка не вылезает за панель.
      const rowBox = await row.boundingBox();
      const panelBox = await page.locator('[data-sidebar-panel="chats"]').boundingBox();
      expect(rowBox, 'строка чата должна иметь размеры').toBeTruthy();
      expect(panelBox, 'панель чатов должна иметь размеры').toBeTruthy();
      if (rowBox && panelBox) {
        expect(
          Math.round(rowBox.x + rowBox.width),
          `строка (${Math.round(rowBox.x + rowBox.width)}px) не должна выходить за панель (${Math.round(
            panelBox.x + panelBox.width,
          )}px) — иначе сайдбар разъезжается`,
        ).toBeLessThanOrEqual(Math.round(panelBox.x + panelBox.width) + 1);
      }

      // 3. Показано именно наше имя (его начало), а не заглушка.
      const visible = ((await title.innerText()) ?? '').trim();
      expect(visible, `в строке должно стоять наше имя, а видно: ${visible.slice(0, 80)}`).toContain(TITLE_PREFIX);

      // Чат должен ещё и открываться — длинное имя не должно ломать переход.
      await row.click();
      await app.waitForChatReady();
      await expect(app.composer(), 'чат с длинным именем должен открываться').toBeVisible({ timeout: 15_000 });
    } finally {
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });
});

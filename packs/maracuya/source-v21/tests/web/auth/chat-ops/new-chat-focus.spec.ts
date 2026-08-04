import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Автофокус в композере сразу после создания нового чата.
 *
 * ОЖИДАНИЕ ЗАКАЗЧИКА vs ФАКТ ПРОДУКТА (проверено 2026-08-04):
 *
 * Ожидание тестировщика: «После создания нового чата курсор сразу в поле
 * ввода».
 *
 * Факт: фича РЕАЛИЗОВАНА в maracuya_web (origin/main, коммит f0b71985 от
 * 04.08.2026 13:42 MSK, "Add autofocus to the input field when creating a
 * chat") — src/components/ChatPage/new/chat-main.tsx (эффект с
 * pendingNewChatFocusRef) и src/lib/virtualNewChat.ts
 * (consumeMaterializedFromDraftConversationId). НО на прод она ЕЩЁ НЕ
 * ЗАДЕПЛОЕНА: прод-бандл на момент проверки собран 03.08.2026 15:07 UTC —
 * ДО этого коммита. Живая проверка на проде 2026-08-04 дала
 * composerFocused: false, document.activeElement — BUTTON.
 *
 * Значит, ключевой assert ниже КРАСНЫЙ до деплоя фронта — это ожидаемый
 * сигнал, а не поломка набора; после деплоя шаг позеленеет сам. Таймаут у
 * него короткий (8с, не дефолтные 20/180), чтобы известный красный шаг не
 * тратил минуты прогона тестировщика на три ретрая.
 */
test.describe('web · действия в чате · фокус в новом чате', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('после создания нового чата курсор сразу в поле ввода', async ({ page }) => {
    // startNewChat() ничего не отправляет — реальная генерация не нужна,
    // requireSpendAllowed() здесь не требуется.
    const app = new WebApp(page);
    await app.startNewChat();

    // Фокус проверяем через page.evaluate сравнением document.activeElement с
    // textarea композера внутри формы отправки, а НЕ через toBeFocused() на
    // локаторе: в headless и при нескольких текстовых полях на странице
    // (например, при открытом переименовании) toBeFocused() на неоднозначном
    // локаторе даёт непонятный вердикт.
    await expect(async () => {
      const state = await page.evaluate(() => {
        const active = document.activeElement;
        const composer = document.querySelector('form textarea');
        return { focused: Boolean(composer) && active === composer, activeTag: active?.tagName ?? 'null' };
      });
      expect(
        state.focused,
        'после создания нового чата фокус должен сразу стоять в композере (textarea в форме отправки), ' +
          `а сейчас document.activeElement — <${state.activeTag}>`,
      ).toBe(true);
    }).toPass({ timeout: 8_000 });
  });
});

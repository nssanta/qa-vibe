import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiPost, apiDelete, type ApiResponse } from '../../../../src/inPageApi';

/**
 * Тумблеры композера (веб-поиск, библиотекарь, глубокий анализ, режим
 * изображений) хранятся на сервере в поле `chat_settings` диалога, а не только в
 * localStorage браузера. Фронт гидратирует их из диалога при открытии и пишет
 * обратно PATCH'ем с задержкой-склейкой (maracuya_web
 * conversationStore.ts → scheduleChatSettingsSync).
 *
 * Проверяем именно ЭТО: переключил тумблер — состояние доехало до сервера и
 * вернулось после перезагрузки страницы. Раньше на этом месте жил тест флага
 * `is_rag`; ту фичу выпилили из фронта 2026-07-31 (коммит 90de19c6, «no UI
 * control could set it»), а `chat_settings` пришли ей на замену и на проде уже
 * работают — проверено 2026-07-31 по прод-бандлу и живым PATCH/GET.
 *
 * Инференса нет, сообщения не отправляются — значит и `--allow-spend` не нужен.
 */

interface ConversationResp {
  conversation_id?: string;
  chat_settings?: {
    web_search?: 'on' | 'off';
    librarian?: boolean;
    deep_analysis?: boolean;
    image_mode?: boolean;
  };
}

/**
 * PATCH в форме in-page fetch: `src/inPageApi.ts` отдаёт только GET/POST/DELETE,
 * а PATCH нужен здесь один раз (правило PORTING_GUIDE #1 — дополнять локально,
 * а не править общий модуль).
 * @param page страница с авторизованной сессией
 * @param url полный URL диалога
 * @param body тело запроса
 * @returns статус и разобранный JSON ответа
 */
async function apiPatch<T = unknown>(page: Page, url: string, body: unknown): Promise<ApiResponse<T>> {
  return page.evaluate(
    async ({ u, b }): Promise<ApiResponse<T>> => {
      try {
        const r = await fetch(u, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(b ?? {}),
        });
        let json: T | null = null;
        try {
          json = (await r.json()) as T;
        } catch {
          json = null;
        }
        return { status: r.status, ok: r.ok, json };
      } catch {
        return { status: -1, ok: false, json: null };
      }
    },
    { u: url, b: body },
  );
}

test.describe('web · действия в чате · настройки тумблеров на сервере', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('chat_settings сохраняются на сервере и отдаются при GET', async ({ page }) => {
    const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, {
      topic: `e2e-chat-settings-${Date.now()}`,
      bots: [],
    });
    expect(created.ok, `POST /conversations → ${created.status}`).toBeTruthy();
    const conversationId = created.json?.conversation_id ?? '';
    expect(conversationId, 'conversation_id создан').toBeTruthy();

    try {
      const settings = { web_search: 'off' as const, librarian: true, deep_analysis: false };
      const patched = await apiPatch<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`, {
        chat_settings: settings,
      });
      expect(
        patched.ok,
        `PATCH chat_settings → ${patched.status}; тело: ${JSON.stringify(patched.json)}. ` +
          'Ответ 400 «Нет допустимых полей для обновления» означает, что на стенде ' +
          'развёрнут conversations-service без поддержки chat_settings',
      ).toBeTruthy();

      const fetched = await apiGet<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`);
      expect(fetched.ok, `GET /conversations/:id → ${fetched.status}`).toBeTruthy();
      expect(fetched.json?.chat_settings?.web_search, 'web_search сохранён').toBe('off');
      expect(fetched.json?.chat_settings?.librarian, 'librarian сохранён').toBe(true);
    } finally {
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });

  test('выключенный веб-поиск возвращается при повторном открытии диалога', async ({ page }) => {
    const app = new WebApp(page);

    // Тумблер уходит на сервер только у СОХРАНЁННОГО диалога: у нового чата он
    // виртуальный, пока не отправлено сообщение (conversationStore.ts пропускает
    // синк без conversationId). Поэтому диалог создаём через API — так
    // проверяется ровно гидратация из chat_settings, без траты на инференс.
    const topic = `e2e-toggle-persist-${Date.now()}`;
    const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, {
      topic,
      bots: [],
    });
    const conversationId = created.json?.conversation_id ?? '';
    expect(conversationId, 'conversation_id создан').toBeTruthy();

    // Открываем диалог КЛИКОМ из списка, а не переходом по /chat/<id>: прямой
    // URL диалога приложение не подхватывает — проверено 2026-07-31, оставалось
    // на новом чате, тумблер тогда виртуальный и на сервер не уходит.
    const chatRow = page.locator('[data-sidebar-panel="chats"] .mc-srow').filter({ hasText: topic }).first();

    try {
      await app.robustGoto('/chat?tab=chats');
      await app.waitForChatReady();
      await expect(chatRow, 'созданный диалог должен появиться в списке').toBeVisible({ timeout: 20_000 });
      await chatRow.click();
      await app.waitForChatReady();

      // Веб-поиск в диалоге включён — выключаем и ждём, пока PATCH (он идёт с
      // задержкой и склейкой изменений) реально доедет до сервера.
      await app.setWebSearch(false);
      await expect
        .poll(
          async () => {
            const res = await apiGet<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`);
            return res.json?.chat_settings?.web_search ?? null;
          },
          {
            message: 'выключенный веб-поиск должен доехать до сервера в chat_settings',
            timeout: 30_000,
          },
        )
        .toBe('off');

      // Перезагружаем страницу и открываем диалог заново: состояние тумблера
      // должно прийти с сервера, а не из памяти вкладки.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await app.waitForChatReady();
      await expect(chatRow).toBeVisible({ timeout: 20_000 });
      await chatRow.click();
      await app.waitForChatReady();
      await expect(
        app.webSearchToggle(),
        'при повторном открытии диалога веб-поиск должен остаться выключенным — состояние берётся из chat_settings',
      ).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 });
    } finally {
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });
});

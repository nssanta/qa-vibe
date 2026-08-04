import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import {
  ChatList,
  uniqueChatName,
  createChatViaApi,
  deleteChatViaApi,
  refreshChatList,
} from '../../../../src/selectors/chats';

// Chat-list row / context-menu selectors are not in WebApp yet — declared here
// per the porting guide instead of touching src/selectors/web.ts. Verified
// against maracuya_web via the ported source (qa-service Sidebar.ts).
//
// Новый тест ниже (выбор чата после удаления, добавлен 2026-08-04) — на
// общем модуле src/selectors/chats.ts (ChatList/createChatViaApi/...), а НЕ
// на chatRow/deleteChat/... из этого файла. Так и задумано (см. шапку
// chats.ts): старая проверка выше остаётся на своих локальных копиях.
const NAME_PREFIX = 'e2e-chat-delete-';

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function chatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

function chatRow(page: Page, title: string | RegExp): Locator {
  return chatRows(page).filter({ hasText: title });
}

/** The currently open chat's row (`.is-active`, ChatItem.tsx) — see `createNamedChat` for why. */
function activeChatRow(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow.is-active');
}

function chatMenuItem(page: Page, label: 'Переименовать чат' | 'Удалить'): Locator {
  return page.locator('.mc-menu-item', { hasText: label });
}

async function openActiveChatMenu(page: Page): Promise<void> {
  const row = activeChatRow(page);
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
}

async function openChatMenu(page: Page, title: string | RegExp): Promise<void> {
  const row = chatRow(page, title).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
}

function renameInput(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow-body input');
}

function deleteChatConfirmButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Удалить', exact: true }).last();
}

async function deleteChat(page: Page, title: string | RegExp): Promise<void> {
  await openChatMenu(page, title);
  await chatMenuItem(page, 'Удалить').click();
  await deleteChatConfirmButton(page).click();
}

/**
 * Creates a fresh chat with a real reply, then renames it to a unique name so
 * later steps can address it unambiguously. A brand-new chat with no messages
 * does not surface as a stable sidebar row (finding ported from qa-service), so
 * a real completion is unavoidable here — gated by the caller via
 * `requireSpendAllowed()`. Addresses the new chat via `is-active`, not "first
 * row" / auto-title: the sidebar re-sorts by activity, and parallel activity on
 * the shared authed session (another spec/worker) can move a just-created chat
 * off position 0, or collide on the same default title before the generated
 * topic arrives.
 */
async function createNamedChat(page: Page, app: WebApp, name: string): Promise<void> {
  await app.startNewChat();
  const ask = waitForAskResponse(page);
  await app.sendMessage('Ответь одним словом: ок');
  await ask;
  await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });

  await openActiveChatMenu(page);
  await chatMenuItem(page, 'Переименовать чат').click();
  const input = renameInput(page);
  await expect(input).toBeVisible({ timeout: 10_000 });
  await input.fill(name);
  await input.press('Enter');
  await expect(chatRow(page, name)).toBeVisible({ timeout: 10_000 });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('web · список чатов · удаление чата', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    // Safety net: reuses the worker's already-logged-in shared page (a fresh
    // context with an injected storageState cookie would boot the SPA as a
    // guest — see authedWeb.ts) to sweep any stray leftover from a crashed run.
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
      await app.waitForChatReady();
      for (let i = 0; i < 10; i += 1) {
        const row = chatRow(page, new RegExp(`^${escapeRegExp(NAME_PREFIX)}`)).first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await deleteChat(page, name);
        await chatRow(page, name).first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      }
    } catch {
      /* best-effort — never fail the run over stray test data */
    }
  });

  test('удаление через контекстное меню убирает чат из списка, и он не появляется вновь после перезагрузки', async ({
    page,
  }) => {
    requireSpendAllowed(); // needs a real reply so the chat gets a stable row to delete
    test.setTimeout(90_000);

    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const app = new WebApp(page);
    await createNamedChat(page, app, chatName);

    await openChatMenu(page, chatName);
    await chatMenuItem(page, 'Удалить').click();

    // DeleteModal: irreversible-action confirmation.
    await expect(page.getByText(`Удалить чат «${chatName}» навсегда?`, { exact: true })).toBeVisible();
    await deleteChatConfirmButton(page).click();

    await expect(page.getByText('Удалено', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(chatRow(page, chatName)).toHaveCount(0);

    // 'commit' (not the default 'load') avoids stalling on the SPA bundle here;
    // waitForChatReady() below already re-navigates if the composer never shows.
    await page.reload({ waitUntil: 'commit' });
    await app.waitForChatReady();
    await expect(chatRow(page, chatName)).toHaveCount(0);
  });

  /**
   * ОЖИДАНИЕ ЗАКАЗЧИКА vs ФАКТ ПРОДУКТА (проверено 2026-08-04):
   *
   * Ожидание тестировщика: «После удаления чата выбран следующий чат».
   *
   * Факт: maracuya_web (origin/main), src/components/ChatPage/index.tsx,
   * handleDeleteConversation (строка 994) при удалении ТЕКУЩЕГО чата делает
   * stopGeneration(id) → await deleteConversation(id) →
   * setCurrentConversation(null) — колонка чата опустошается, эффект
   * авто-открытия заводит ЧЕРНОВИК НОВОГО ЧАТА. Следующий чат из списка НЕ
   * выбирается автоматически.
   *
   * Тест написан ПО ОЖИДАНИЮ ТЕСТИРОВЩИКА (решение владельца): он краснеет
   * из-за ОТСУТСТВИЯ фичи на фронте, а не из-за поломки набора — это
   * осознанный сигнал фронту. Ключевой assert ниже — с КОРОТКИМ таймаутом
   * (8с, не дефолтные 20/180): известный красный шаг не должен съедать
   * минуты прогона тестировщика на три ретрая.
   */
  test('после удаления открытого чата открывается следующий чат из списка', async ({ page }) => {
    test.setTimeout(60_000);

    const chats = new ChatList(page);
    const app = new WebApp(page);
    const nameA = uniqueChatName('del-order-a');
    const nameB = uniqueChatName('del-order-b');
    let idA = '';
    let idB = '';

    try {
      // API, а не createNamedChat выше: чтобы проверить, какой чат станет
      // активным ПОСЛЕ удаления, реальный ответ модели не нужен.
      idA = await createChatViaApi(page, nameA);
      idB = await createChatViaApi(page, nameB);
      // Обновление списка обязательно: чаты заведены мимо интерфейса, а сайдбар
      // сам их не переспрашивает — без этого строки не появятся вовсе
      // (проверено на живом проде 2026-08-04, см. refreshChatList в chats.ts).
      await refreshChatList(page);

      await expect(chats.row(nameA), `чат "${nameA}" должен появиться в сайдбаре после создания`).toBeVisible({
        timeout: 20_000,
      });
      await expect(chats.row(nameB), `чат "${nameB}" должен появиться в сайдбаре после создания`).toBeVisible({
        timeout: 20_000,
      });

      await chats.open(nameA);
      await chats.deleteChat(nameA);
      await expect(chats.row(nameA), `чат "${nameA}" должен исчезнуть из списка после удаления`).toHaveCount(0, {
        timeout: 15_000,
      });

      // КЛЮЧЕВОЙ assert — намеренно короткий таймаут. Сейчас после удаления
      // открытого чата активная строка не появляется вовсе (см. блок
      // "ОЖИДАНИЕ vs ФАКТ" выше), поэтому это ожидаемо красный шаг: в
      // сообщении фиксируем фактическое состояние (виден ли композер,
      // сколько сообщений в ленте), чтобы из отчёта было видно, что реально
      // произошло — черновик нового чата, а не ошибка сети/теста.
      await expect(async () => {
        const activeCount = await chats.activeRow().count();
        const composerVisible = await app.composer().isVisible().catch(() => false);
        const messageCount = await page.locator('[data-chat-message-id]').count();
        expect(
          activeCount,
          `после удаления открытого чата "${nameA}" в списке должен стать активным следующий чат, ` +
            `но активных строк сейчас нет (композер виден: ${composerVisible}, сообщений в ленте: ${messageCount}) ` +
            '— фронт заводит черновик нового чата вместо выбора следующего из списка',
        ).toBeGreaterThan(0);
        const activeText = (await chats.activeRow().first().innerText()).trim();
        expect(activeText, `активным не должен оставаться удалённый чат "${nameA}"`).not.toBe(nameA);
      }).toPass({ timeout: 8_000 });
    } finally {
      if (idA) await deleteChatViaApi(page, idA);
      if (idB) await deleteChatViaApi(page, idB);
    }
  });
});

import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import {
  ChatList,
  CHAT_PREFIX,
  uniqueChatName,
  createChatViaApi,
  deleteChatViaApi,
  listConversations,
  refreshChatList,
} from '../../../../src/selectors/chats';

// Chat-list row / context-menu selectors are not in WebApp yet — declared here
// per the porting guide instead of touching src/selectors/web.ts. Verified
// against maracuya_web via the ported source (qa-service Sidebar.ts).
//
// Новый тест ниже (порядок закреплённых чатов, добавлен 2026-08-04) — на
// общем модуле src/selectors/chats.ts (ChatList/createChatViaApi/...), а НЕ
// на chatRow/isChatPinned/... из этого файла. Так и задумано (см. шапку
// chats.ts): старая проверка выше остаётся на своих локальных копиях, а
// переписывать её ради единообразия — отдельная задача, не эта.
const NAME_PREFIX = 'e2e-chat-pin-';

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

function chatMenuItem(
  page: Page,
  label: 'Закрепить этот чат' | 'Открепить этот чат' | 'Переименовать чат' | 'Удалить',
): Locator {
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
 * Pin state is read straight off the row's body: the `Pin` icon (lucide-react,
 * `svg.lucide-pin`) renders only when `chat.is_pinned` (ChatItem.tsx) — no need
 * to open the menu just to check it.
 */
async function isChatPinned(page: Page, title: string | RegExp): Promise<boolean> {
  return (await chatRow(page, title).locator('svg.lucide-pin').count()) > 0;
}

async function toggleChatPin(page: Page, title: string | RegExp): Promise<void> {
  await openChatMenu(page, title);
  const pinItem = chatMenuItem(page, 'Закрепить этот чат');
  if (await pinItem.isVisible().catch(() => false)) {
    await pinItem.click();
  } else {
    await chatMenuItem(page, 'Открепить этот чат').click();
  }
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

test.describe('web · список чатов · закрепление чата', () => {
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

  test('закрепление и открепление чата отражается в сайдбаре', async ({ page }) => {
    requireSpendAllowed(); // needs a real reply so the chat gets a stable row to pin
    test.setTimeout(90_000);

    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const app = new WebApp(page);
    await createNamedChat(page, app, chatName);

    try {
      expect(await isChatPinned(page, chatName), 'a freshly created chat must not be pinned').toBe(false);

      await toggleChatPin(page, chatName);
      await expect(async () => {
        expect(await isChatPinned(page, chatName)).toBe(true);
      }).toPass({ timeout: 10_000 });

      // The menu item's label flipped to "Открепить этот чат".
      await openChatMenu(page, chatName);
      await expect(chatMenuItem(page, 'Открепить этот чат')).toBeVisible();
      await page.keyboard.press('Escape');

      await toggleChatPin(page, chatName);
      await expect(async () => {
        expect(await isChatPinned(page, chatName)).toBe(false);
      }).toPass({ timeout: 10_000 });

      await openChatMenu(page, chatName);
      await expect(chatMenuItem(page, 'Закрепить этот чат')).toBeVisible();
      await page.keyboard.press('Escape');
    } finally {
      await deleteChat(page, chatName).catch(() => {});
    }
  });

  /**
   * Порядок строк в сайдбаре после закрепления. Не переиспользует
   * createNamedChat выше: для проверки ПОРЯДКА не нужен реальный ответ модели,
   * а createNamedChat платит за него живой генерацией. createChatViaApi
   * (src/selectors/chats.ts) создаёт чат тем же POST /conversations, каким
   * это делает сам продукт (lib/virtualNewChat.ts), и даёт видимую строку в
   * сайдбаре СРАЗУ — проверено на живом проде 2026-08-04, платить генерацией
   * ради строки в списке не нужно.
   */
  test('закреплённый чат становится выше незакреплённого в списке чатов', async ({ page }) => {
    test.setTimeout(60_000);

    const chats = new ChatList(page);
    const nameA = uniqueChatName('order-a');
    const nameB = uniqueChatName('order-b');
    let idA = '';
    let idB = '';

    try {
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

      // Имена ТОЛЬКО наших чатов сверху вниз — аккаунт общий, в сайдбаре
      // вперемешку лежат чужие чаты, и без фильтра по префиксу сравнение
      // позиций было бы ложным.
      const ourOrder = async (): Promise<string[]> =>
        (await chats.visibleRowNames()).filter((n) => n.startsWith(CHAT_PREFIX));

      const initialOrder = await ourOrder();
      const posA = initialOrder.indexOf(nameA);
      const posB = initialOrder.indexOf(nameB);
      expect(
        posA,
        `чат "${nameA}" должен быть среди наших чатов; видно: ${initialOrder.join(', ')}`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        posB,
        `чат "${nameB}" должен быть среди наших чатов; видно: ${initialOrder.join(', ')}`,
      ).toBeGreaterThanOrEqual(0);

      // Закрепляем тот из двух, который сейчас НИЖЕ — тест не должен
      // угадывать, какой из двух чатов лёг наверх при создании.
      const target = posA < posB ? nameB : nameA;
      const targetId = target === nameA ? idA : idB;

      await chats.togglePin(target);
      await expect(async () => {
        expect(await chats.isPinned(target)).toBe(true);
      }).toPass({ timeout: 10_000 });

      await expect(async () => {
        const order = await ourOrder();
        expect(
          order[0],
          `после закрепления "${target}" должен стать первым среди наших чатов; видно: ${order.join(', ')}`,
        ).toBe(target);
      }).toPass({ timeout: 10_000 });

      // Подтверждаем не только визуально, но и на backend.
      await expect(async () => {
        const list = await listConversations(page);
        const conv = list.find((c) => c.conversation_id === targetId);
        expect(
          conv?.is_pinned,
          `в /conversations у чата "${target}" is_pinned должен стать true после закрепления`,
        ).toBe(true);
      }).toPass({ timeout: 10_000 });

      // Открепляем обратно. Строгого возврата к прежнему порядку НЕ требуем —
      // продукт этого не обещает (см. folder-pin-attach.spec.ts, тот же вывод
      // для папок), важен только сам факт снятия закрепления.
      await chats.togglePin(target);
      await expect(async () => {
        expect(await chats.isPinned(target)).toBe(false);
      }).toPass({ timeout: 10_000 });
    } finally {
      if (idA) await deleteChatViaApi(page, idA);
      if (idB) await deleteChatViaApi(page, idB);
    }
  });
});

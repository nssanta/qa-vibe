/**
 * Web · действия в чате · «Удаленный агент» в шапке чата.
 *
 * ChatHeader.tsx (проверено 2026-08-04, origin/main maracuya_web, строки
 * ~143-159): `headerBots = availableBots`, а `availableBots` в chat-main.tsx —
 * это просто `currentConversation.bots`. Когда у чата не осталось ни одного
 * известного бота ИЛИ у первого бота не резолвится имя, кнопка переключателя
 * агента в шапке вместо имени печатает `t("deletedAgent")`:
 *
 *   const activeBotName = currentConversation &&
 *     (headerBots.length === 0 || !resolvedBotName)
 *     ? t("deletedAgent")
 *     : resolvedBotName;
 *
 * Ключ `deletedAgent` в `src/i18n/locales/ru/chat.json` (сверено построчно
 * 2026-08-04) — строка `"Удаленный агент"` (именно так, БЕЗ буквы «ё»).
 *
 * Комментарий в самом ChatHeader.tsx описывает два разных случая, покрытых
 * двумя тестами ниже:
 *   1) удаление в ТЕКУЩЕЙ сессии — `deleteBot` (botStore.ts) синхронно зовёт
 *      `useConversationStore.getState().removeBotFromConversations(id)`, та
 *      вычищает бота из `bots` во ВСЕХ хранимых на клиенте чатах, включая
 *      `currentConversation` — значит `headerBots.length === 0` и шапка
 *      обновляется РЕАКТИВНО, без повторного открытия чата и независимо от
 *      того, какая вкладка сайдбара (Чаты/Агенты) сейчас активна: главная
 *      область чата не привязана к вкладке сайдбара;
 *   2) ПОСЛЕ ПЕРЕЗАГРУЗКИ — клиентский кэш пуст, чат приходит с бэкенда
 *      заново; бэкенд всё ещё отдаёт ссылку на удалённого бота, но с пустым
 *      именем, поэтому `resolvedBotName` пуст и включается та же ветка.
 *
 * Оба теста создают чат БЕЗ реальной генерации — через `createChatViaApi`
 * (src/selectors/chats.ts, `POST /conversations` тем же payload'ом, каким
 * это делает сам продукт), передавая туда только что созданного приватного
 * агента как единственного бота чата. `DELETE /bots/delete/{id}` — тот же
 * эндпоинт, что и в agent-copy-info.spec.ts/agent-pin-search.spec.ts, только
 * пункт меню строки здесь всегда «Удалить» (приватный агент, `privateAction`
 * по умолчанию — `"delete"`).
 *
 * Каждый тест — со своим агентом и своим чатом (не переиспользуют друг
 * друга), чтобы падение одного сценария сразу показывало, какой из двух
 * случаев сломан, а не гадать по общему стейту.
 *
 * Agents-tab/row-menu selectors are not in WebApp yet — declared here per the
 * established porting guide (copied from agent-pin-search.spec.ts, same as
 * every other file in tests/web/auth/agents/).
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { apiGet } from '../../../../src/inPageApi';
import { urls } from '../../../../src/config';
import {
  ChatList,
  createChatViaApi,
  deleteChatViaApi,
  refreshChatList,
  uniqueChatName,
} from '../../../../src/selectors/chats';

const NAME_PREFIX = 'e2e-agent-delhdr-';

/** One row of GET /bots/list — only the fields this spec reads/forwards to createChatViaApi. */
interface CatalogBot {
  id: string;
  name?: unknown;
  image?: string;
  visibility?: string;
}

function agentsPanel(page: Page): Locator {
  return page.locator('[data-sidebar-panel="agents"]');
}

function agentRow(page: Page, name: string | RegExp): Locator {
  return agentsPanel(page).locator('.mc-srow').filter({ hasText: name });
}

function newAgentButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Новый агент' }).first();
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentNameInput(page: Page): Locator {
  return page.locator('input[name="agent-name"]');
}

function agentProviderTrigger(page: Page): Locator {
  return agentDialog(page).locator('[data-slot="popover-trigger"]').nth(0);
}

function agentModelTrigger(page: Page): Locator {
  return agentDialog(page).locator('[data-slot="popover-trigger"]').nth(1);
}

function agentPopoverOption(page: Page, label: string | RegExp): Locator {
  return page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: label });
}

function agentSaveButton(page: Page): Locator {
  return agentDialog(page).getByRole('button', { name: 'Сохранить', exact: true });
}

function agentCloseDialogButton(page: Page): Locator {
  return agentDialog(page).getByRole('button', { name: 'Закрыть' });
}

function agentSaveSuccessToast(page: Page): Locator {
  return page.getByText('Агент успешно сохранён');
}

function agentMenuItem(page: Page, label: 'Удалить'): Locator {
  return page.locator('.mc-menu-item', { hasText: label });
}

function agentDeleteConfirmButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Удалить' }).last();
}

async function openAgentRowMenu(page: Page, name: string | RegExp): Promise<void> {
  const row = agentRow(page, name).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
}

async function deleteAgentViaMenu(page: Page, name: string | RegExp): Promise<void> {
  await openAgentRowMenu(page, name);
  await agentMenuItem(page, 'Удалить').click();
  await agentDeleteConfirmButton(page).click();
}

/** Create a private agent through the real form — same path as agent-crud.spec.ts. */
async function createPrivateAgent(page: Page, name: string): Promise<void> {
  await newAgentButton(page).click();
  await expect(agentDialog(page), 'диалог создания агента должен открыться').toBeVisible({ timeout: 15_000 });
  await agentNameInput(page).fill(name);
  await agentProviderTrigger(page).click();
  await agentPopoverOption(page, 'Maracuya').first().click();
  await agentModelTrigger(page).click();
  await agentPopoverOption(page, /Air/i).first().click();
  await agentSaveButton(page).click();
  await expect(agentSaveSuccessToast(page), 'после «Сохранить» должен появиться тост об успехе').toBeVisible({
    timeout: 15_000,
  });
  await agentCloseDialogButton(page).click();
  await expect(agentDialog(page), 'диалог создания должен закрыться после «Закрыть»').toBeHidden({ timeout: 10_000 });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** GET /bots/list — тот же каталожный эндпоинт, что и в agent-copy-info.spec.ts. */
async function listBots(page: Page): Promise<CatalogBot[]> {
  const res = await apiGet<{ bots?: CatalogBot[] }>(page, `${urls.api}/bots/list?page=1&limit=100`);
  expect(res.ok, `GET /bots/list должен вернуть успех, получили статус ${res.status}`).toBe(true);
  return res.json?.bots ?? [];
}

/**
 * Кнопка переключателя агента в шапке чата. `button.mc-set-btn.mc-wash-btn`
 * встречается в приложении многократно (модалки/сайдбар), но с ребёнком
 * `span.truncate` внутри — только эта: ChatHeader.tsx рендерит имя активного
 * бота именно в таком span (проверено 2026-08-04, единственное вхождение
 * `<span className="truncate ...">{activeBotLabel}</span>` во всём репо).
 */
function headerAgentButton(page: Page): Locator {
  return page
    .locator('button.mc-set-btn.mc-wash-btn')
    .filter({ has: page.locator('span.truncate') })
    .first();
}

test.describe('web · действия в чате · удалённый агент в шапке', () => {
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
    // guest — see authedWeb.ts) to sweep this file's agent(s) plus any stray
    // leftovers from a crashed run, all matched by name prefix only. Chats
    // created via createChatViaApi are cleaned per-test in `finally` (their
    // ids are known there); this sweep only covers the agents.
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      for (let i = 0; i < 10; i += 1) {
        const row = agentRow(page, new RegExp(`^${escapeRegExp(NAME_PREFIX)}`)).first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await deleteAgentViaMenu(page, name);
        await agentRow(page, name).first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      }
    } catch {
      /* best-effort — never fail the run over stray test data */
    }
  });

  test('удаление агента в текущей сессии сразу меняет имя в шапке на «Удаленный агент»', async ({ page }) => {
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const chats = new ChatList(page);
    const agentName = `${NAME_PREFIX}live-${Date.now()}`;
    const chatName = uniqueChatName('delhdr-live');
    let chatId = '';

    await app.sidebarTab('Агенты').click();
    await createPrivateAgent(page, agentName);
    await expect(agentRow(page, agentName), `созданный агент "${agentName}" должен быть виден в списке "Агенты"`).toBeVisible(
      { timeout: 15_000 },
    );

    try {
      const bots = await listBots(page);
      const bot = bots.find((b) => b.name === agentName);
      expect(bot?.id, `созданный агент "${agentName}" должен быть виден в GET /bots/list с id`).toBeTruthy();

      chatId = await createChatViaApi(page, chatName, [{ id: bot!.id, image: bot!.image ?? '', name: bot!.name }]);
      // Чат заведён мимо интерфейса — сайдбар сам его не переспрашивает, строка
      // появится только после обновления списка (проверено на проде 2026-08-04).
      await refreshChatList(page);

      await app.ensureChatsTab();
      await chats.open(chatName);

      await expect(
        headerAgentButton(page),
        `в шапке открытого чата должно быть видно имя агента "${agentName}"`,
      ).toHaveText(agentName, { timeout: 15_000 });

      // Удаляем агента, не покидая открытый чат — только переключаем вкладку
      // сайдбара на "Агенты" (главная область чата от вкладки сайдбара не
      // зависит, см. docstring файла). removeBotFromConversations должен
      // отреагировать РЕАКТИВНО, без повторного клика по строке чата.
      await app.sidebarTab('Агенты').click();
      await deleteAgentViaMenu(page, agentName);
      await expect(agentRow(page, agentName), 'агент должен пропасть из списка "Агенты" после удаления').toHaveCount(
        0,
        { timeout: 15_000 },
      );

      await expect(
        headerAgentButton(page),
        'после удаления агента шапка того же (не переоткрытого) чата должна показать «Удаленный агент»',
      ).toHaveText('Удаленный агент', { timeout: 15_000 });
    } finally {
      if (chatId) await deleteChatViaApi(page, chatId).catch(() => {});
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      await deleteAgentViaMenu(page, agentName).catch(() => {});
    }
  });

  test('после перезагрузки страницы шапка чата с удалённым агентом всё равно показывает «Удаленный агент»', async ({
    page,
  }) => {
    test.setTimeout(150_000); // robustReload budgets up to ~110s on a flaky reload.

    const app = new WebApp(page);
    const chats = new ChatList(page);
    const agentName = `${NAME_PREFIX}reload-${Date.now()}`;
    const chatName = uniqueChatName('delhdr-reload');
    let chatId = '';

    await app.sidebarTab('Агенты').click();
    await createPrivateAgent(page, agentName);
    await expect(agentRow(page, agentName), `созданный агент "${agentName}" должен быть виден в списке "Агенты"`).toBeVisible(
      { timeout: 15_000 },
    );

    try {
      const bots = await listBots(page);
      const bot = bots.find((b) => b.name === agentName);
      expect(bot?.id, `созданный агент "${agentName}" должен быть виден в GET /bots/list с id`).toBeTruthy();

      chatId = await createChatViaApi(page, chatName, [{ id: bot!.id, image: bot!.image ?? '', name: bot!.name }]);
      // Чат заведён мимо интерфейса — сайдбар сам его не переспрашивает, строка
      // появится только после обновления списка (проверено на проде 2026-08-04).
      await refreshChatList(page);

      await app.ensureChatsTab();
      await chats.open(chatName);
      await expect(
        headerAgentButton(page),
        `в шапке открытого чата должно быть видно имя агента "${agentName}"`,
      ).toHaveText(agentName, { timeout: 15_000 });

      await app.sidebarTab('Агенты').click();
      await deleteAgentViaMenu(page, agentName);
      await expect(agentRow(page, agentName), 'агент должен пропасть из списка "Агенты" после удаления').toHaveCount(
        0,
        { timeout: 15_000 },
      );

      // Перезагрузка сбрасывает клиентский кэш zustand: следующая проверка
      // идёт по тому, что реально отдаёт бэкенд для этого чата, а не по
      // оптимистичному removeBotFromConversations из первого теста.
      await app.robustReload(app.composer());
      await app.ensureChatsTab();
      await chats.open(chatName);

      await expect(
        headerAgentButton(page),
        'после перезагрузки шапка чата с удалённым агентом должна показывать «Удаленный агент» ' +
          '(бэкенд отдаёт чат со ссылкой на удалённого агента и пустым именем)',
      ).toHaveText('Удаленный агент', { timeout: 15_000 });
    } finally {
      if (chatId) await deleteChatViaApi(page, chatId).catch(() => {});
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      await deleteAgentViaMenu(page, agentName).catch(() => {});
    }
  });
});

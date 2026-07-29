import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Chat-list row / context-menu selectors are not in WebApp yet — declared here
// per the porting guide instead of touching src/selectors/web.ts. Verified
// against maracuya_web via the ported source (qa-service Sidebar.ts).
const NAME_PREFIX = 'e2e-chat-rename-';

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

/**
 * The currently open chat's row (`.is-active`, ChatItem.tsx). Used to address
 * our own just-created chat instead of "first row in the list" / its
 * auto-title: the sidebar re-sorts by activity, and parallel activity on the
 * shared authed session (another spec/worker) can move a just-created chat off
 * position 0, or collide on the same default title before the generated topic
 * arrives (finding ported from qa-service, confirmed live against dev — a
 * "first row" locator once picked up a foreign chat).
 */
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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('web · список чатов · переименование чата', () => {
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
    // guest — see authedWeb.ts) to sweep the renamed chat plus any stray
    // leftovers from a crashed run.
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

  test('переименование сохраняется в сайдбаре после перезагрузки', async ({ page }) => {
    requireSpendAllowed(); // needs a real reply so the chat gets a title + a stable row
    test.setTimeout(90_000);

    const app = new WebApp(page);
    await app.startNewChat();

    // A brand-new chat with no messages does not surface as a stable sidebar row
    // (finding ported from qa-service) — send one to get a topic + a stable row.
    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: ок');
    await ask;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });

    await expect(activeChatRow(page)).toBeVisible({ timeout: 15_000 });

    const renamedName = `${NAME_PREFIX}${Date.now()}`;

    await openActiveChatMenu(page);
    await chatMenuItem(page, 'Переименовать чат').click();
    const input = renameInput(page);
    await expect(input).toBeVisible({ timeout: 10_000 });

    await input.fill(renamedName);
    await input.press('Enter');

    await expect(page.getByText('Чат переименован', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(chatRow(page, renamedName)).toBeVisible({ timeout: 10_000 });
    // The old title's rename input is no longer showing for this row.
    await expect(renameInput(page)).toHaveCount(0);

    // 'commit' avoids stalling on the SPA bundle here (domcontentloaded only
    // proves the raw HTML parsed); waitForChatReady() below already re-navigates
    // if the composer never shows.
    await page.reload({ waitUntil: 'commit' });
    await app.waitForChatReady();

    await expect(chatRow(page, renamedName)).toBeVisible({ timeout: 15_000 });
  });
});

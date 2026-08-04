import type { Locator, Page, Request, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Chat-list row / context-menu / search selectors are not in WebApp yet —
// declared here per the porting guide instead of touching src/selectors/web.ts.
// Search locators match the guest variant (tests/web/chat-list/search.spec.ts)
// for consistency — same UI, no authed-only markup.
const NAME_PREFIX = 'e2e-chat-search-';

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/**
 * GET .../conversations or .../conversations/search — the chat-list fetch and
 * the server-side (ES-backend) search endpoint that the local sidebar filter
 * must NOT trigger. `endsWith` (not a substring test) so a per-conversation
 * route like `.../conversations/<id>` never false-positives.
 */
/**
 * A SERVER-SIDE SEARCH request — the thing sidebar filtering must not need.
 *
 * Deliberately does NOT count plain `GET /conversations?page=N`: the sidebar list
 * is paginated and lazily extends itself, so clearing the filter legitimately
 * pulls in further pages (a real run emitted page=6 and page=7 right after the
 * field was cleared). Treating those as a violation would fail the test for
 * ordinary list behaviour instead of for the thing being checked — that the
 * filtering itself happens locally rather than through a search endpoint.
 */
function isConversationsSearchRequest(url: string): boolean {
  return new URL(url).pathname.endsWith('/conversations/search');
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

function sidebarSearchInput(page: Page): Locator {
  return page.getByPlaceholder('Поиск').first();
}

/** No accessible name in the markup — anchored structurally: last button of the search row's container. */
function sidebarSearchToggle(page: Page): Locator {
  return sidebarSearchInput(page).locator('..').locator('..').getByRole('button').last();
}

function noChatSearchResults(page: Page): Locator {
  return page.getByText('Ничего не найдено', { exact: true });
}

/**
 * Creates a fresh chat with a real reply, then renames it to a unique name so
 * search can address it unambiguously — searching by the auto-title would not
 * be guaranteed unique among the account's older chats. A brand-new chat with
 * no messages does not surface as a stable sidebar row (finding ported from
 * qa-service), so a real completion is unavoidable here — gated by the caller
 * via `requireSpendAllowed()`. Addresses the new chat via `is-active`, not
 * "first row" / auto-title: the sidebar re-sorts by activity, and parallel
 * activity on the shared authed session can move a just-created chat off
 * position 0, or collide on the same default title before the generated topic
 * arrives.
 */
async function createNamedChat(page: Page, app: WebApp, name: string): Promise<void> {
  await app.startNewChat();
  const ask = waitForAskResponse(page);
  await app.sendMessage('Ответь одним словом: ок');
  await ask;
  await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
  // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
  await app.assertDailyLimitNotReached();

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

test.describe('web · список чатов · поиск находит свой чат', () => {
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

  test('поиск по точному имени находит чат, случайная строка не находит ничего', async ({ page }) => {
    requireSpendAllowed(); // needs a real reply so the chat gets a stable row to search for
    test.setTimeout(90_000);

    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const app = new WebApp(page);
    await createNamedChat(page, app, chatName);

    try {
      await sidebarSearchToggle(page).click();
      await expect(sidebarSearchInput(page)).toBeVisible();

      // Baseline: how many chat rows show before any query is typed.
      const totalRowsBefore = await chatRows(page).count();

      await sidebarSearchInput(page).fill(chatName);

      await expect(chatRow(page, chatName)).toBeVisible({ timeout: 10_000 });
      // The unique name narrows the (locally-filtered) list down to just this chat.
      await expect(
        chatRows(page),
        'фильтр по уникальному имени должен сузить список ровно до одного чата',
      ).toHaveCount(1, { timeout: 10_000 });

      // Filtering the sidebar must be LOCAL: the product narrows the
      // already-loaded list in memory (chat-sidebar.tsx:547-559,599-611), and a
      // server-side search endpoint is only wired up behind
      // VITE_SEARCH_BACKEND=es, which is off by default. So no
      // /conversations/search may fire here. Ordinary pagination of the list is
      // NOT counted — see isConversationsSearchRequest above for why.
      // The listener spans only this narrow window and is always detached in
      // `finally` — `page` is the shared worker-scoped page
      // (fixtures/authedWeb.ts), so a leaked listener would bleed into every
      // later test in this file.
      const requestsDuringClear: string[] = [];
      const onRequestDuringClear = (req: Request): void => {
        if (req.method() === 'GET' && isConversationsSearchRequest(req.url())) requestsDuringClear.push(req.url());
      };
      page.on('request', onRequestDuringClear);
      try {
        await sidebarSearchInput(page).fill('');
        // NOT an exact match against totalRowsBefore. The sidebar list is
        // paginated/infinite-scrolled, and narrowing it to a single row makes the
        // end of the list visible, which pulls in further pages — a real run went
        // 51 rows → filtered to 1 → 326 rows after clearing. Demanding the old
        // count back would be the test inventing a requirement the product never
        // makes. What must hold is that the filter is genuinely gone: at least
        // everything that was listed before is listed again.
        await expect
          .poll(() => chatRows(page).count(), {
            message: 'очистка поля поиска должна снять фильтр и вернуть список чатов целиком',
            timeout: 10_000,
          })
          .toBeGreaterThanOrEqual(totalRowsBefore);
        // And specifically: the chat is no longer the ONLY row on screen.
        await expect(
          chatRows(page),
          'после очистки поиска в списке должен остаться не только найденный чат',
        ).not.toHaveCount(1);
      } finally {
        page.off('request', onRequestDuringClear);
      }
      expect(
        requestsDuringClear,
        'фильтрация списка чатов должна происходить локально: при очистке поиска не должен уходить ' +
          `серверный поиск /conversations/search, но ушло: ${requestsDuringClear.join(', ')}`,
      ).toEqual([]);

      // A garbage string that is guaranteed not to appear in any chat.
      await sidebarSearchInput(page).fill('qa-e2e-заведомо-несуществующий-чат-000');
      await expect(chatRow(page, chatName)).toHaveCount(0, { timeout: 10_000 });
      await expect(noChatSearchResults(page)).toBeVisible({ timeout: 10_000 });

      // Close search — leave no side effect on the UI.
      await sidebarSearchToggle(page).click();
      await expect(sidebarSearchInput(page)).toHaveValue('');
    } finally {
      await deleteChat(page, chatName).catch(() => {});
    }
  });
});

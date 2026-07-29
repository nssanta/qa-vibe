/**
 * In-chat message search: filtering the MESSAGE HISTORY of the currently
 * open conversation by text content, via the magnifying-glass icon in the
 * chat header (ChatHeader.tsx). It calls `searchMessagesInConversation`
 * (messageService.ts:552) -> GET /conversations/messages/search, and the
 * matching messages replace the normal list rendered by MessagesArea (its
 * `searchMessages` prop, fed from chat-main.tsx's `displayMessages`).
 *
 * This is a DIFFERENT feature from the sidebar chat-LIST search covered by
 * chat-list/chat-search-authed.spec.ts: that one filters the list of
 * CONVERSATIONS by title/topic (a local in-memory filter, or the ES backend
 * behind VITE_SEARCH_BACKEND=es) and never looks at message content at all.
 * This file is about searching inside the messages of ONE already-open
 * conversation.
 */
import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiPost, apiDelete } from '../../../../src/inPageApi';

// Chat-list row selectors are not in WebApp yet — declared here per the
// porting guide instead of touching src/selectors/web.ts (mirrors
// chat-list/chat-share.spec.ts and chat-list/chat-search-authed.spec.ts,
// which redeclare the same small set locally rather than sharing across
// spec files).
const NAME_PREFIX = 'e2e-msg-search-';

interface ConversationResp {
  conversation_id?: string;
  topic?: string;
}

/** Verified against conversations-service models/requests.go GetMessagesResponse. */
interface SearchMessagesResponse {
  messages?: Array<{ content?: string }>;
}

/** `GET /conversations` returns a bare array in some builds and `{conversations: []}`
 *  in others (mirrors the dual-shape handling in chat-list/chat-share.spec.ts). */
function conversationList(
  json: ConversationResp[] | { conversations?: ConversationResp[] } | null,
): ConversationResp[] {
  if (Array.isArray(json)) return json;
  return json?.conversations ?? [];
}

function chatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

function chatRow(page: Page, title: string | RegExp): Locator {
  return chatRows(page).filter({ hasText: title });
}

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

function messageWithText(page: Page, text: string): Locator {
  return messageContainers(page).filter({ hasText: text });
}

/**
 * The in-chat search TOGGLE button (magnifying glass, top-right of the open
 * chat, next to the model/agent selector) — ChatHeader.tsx:359-368. Matched
 * by its accessible name: verified (grepped the whole frontend source) that
 * `aria-label={t("search")}` ("Поиск") occurs EXACTLY ONCE in the entire
 * app — right here. The sidebar's own search toggle (SideBarHeader.tsx:
 * 149-177) has NO aria-label at all (chat-list/chat-search-authed.spec.ts
 * anchors it structurally for exactly that reason), so an exact
 * accessible-name match resolves to this one button, unambiguously.
 */
function inChatSearchToggle(page: Page): Locator {
  return page.getByRole('button', { name: 'Поиск', exact: true });
}

/**
 * The in-chat message-search input (ChatHeader.tsx:344-351). Its placeholder
 * ("Поиск") is NOT unique by itself — the sidebar's chat-list search input
 * (SideBarHeader.tsx:139-146) shares the exact same t("search") placeholder,
 * and both inputs are always mounted in the DOM (only visually collapsed to
 * width 0 while their own `isSearch` is false). Scoped to the toggle
 * button's own parent row (ChatHeader.tsx:252, the
 * `<div className="relative w-full flex items-center justify-start ...">`
 * that directly wraps the logo / model-switcher / search field / this
 * toggle) — ChatHeader is a sibling of the sidebar, never nested inside it,
 * so that row never contains the sidebar's search input.
 */
function inChatSearchInput(page: Page): Locator {
  return inChatSearchToggle(page).locator('..').getByPlaceholder('Поиск');
}

function isMessageSearchRequest(url: string): boolean {
  return new URL(url).pathname.endsWith('/conversations/messages/search');
}

/**
 * Wait for the in-chat search request for a SPECIFIC conversation
 * (searchMessagesInConversation -> GET /conversations/messages/search
 * ?query=...&conversation_id=..., chat-main.tsx:1448-1453). Call BEFORE the
 * fill() that is expected to trigger it (there is a 400ms debounce —
 * useDebounce(searchQuery, 400) at chat-main.tsx:1415), await AFTER — same
 * rule as waitForAskResponse elsewhere in this suite: a listener attached
 * after the action can miss a response that resolves first.
 */
function waitForMessageSearchResponse(page: Page, conversationId: string): Promise<Response> {
  return page.waitForResponse(
    (res) =>
      res.request().method() === 'GET' &&
      isMessageSearchRequest(res.url()) &&
      new URL(res.url()).searchParams.get('conversation_id') === conversationId,
    { timeout: 15_000 },
  );
}

/**
 * Create a conversation with one real message via the API (plain REST
 * writes — no LLM call involved, so no requireSpendAllowed() needed; mirrors
 * chat-list/chat-share.spec.ts's approach), then open it from the sidebar so
 * it becomes `currentConversation` — required for the in-chat search call,
 * which is scoped by conversation_id (chat-main.tsx:1440-1453).
 */
async function createOpenChatWithMessage(
  page: Page,
  app: WebApp,
  topic: string,
  content: string,
  uniqueToken: string,
): Promise<string> {
  const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, { topic });
  expect(created.ok, `создание чата через POST /conversations должно пройти успешно → ${created.status}`).toBeTruthy();
  const conversationId = created.json?.conversation_id ?? '';
  expect(conversationId, 'POST /conversations должен вернуть непустой conversation_id').toBeTruthy();

  const messageRes = await apiPost(page, `${urls.api}/conversations/${conversationId}/messages`, { content });
  expect(
    messageRes.ok,
    `создание сообщения через POST /conversations/:id/messages должно пройти успешно → ${messageRes.status}`,
  ).toBeTruthy();

  await page.reload({ waitUntil: 'commit' });
  await app.waitForChatReady();
  await expect(
    chatRow(page, topic),
    'чат, созданный через API, должен появиться в сайдбаре после перезагрузки списка',
  ).toBeVisible({ timeout: 15_000 });

  await chatRow(page, topic).first().click();
  await expect(
    messageWithText(page, uniqueToken),
    'после открытия чата должно быть видно созданное сообщение (обычная, ещё не отфильтрованная лента)',
  ).toBeVisible({ timeout: 15_000 });

  return conversationId;
}

test.describe('web · действия в чате · поиск по сообщениям в открытом чате', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(60_000);
    // Safety net for a crashed run — each test below also deletes its own
    // chat in `finally`. Mirrors chat-list/chat-share.spec.ts's afterAll:
    // goes straight through the API (these chats are created via the API,
    // not the sidebar rename flow), reusing the worker's already-logged-in
    // shared page.
    const page = authed.page;
    if (!page) return;
    try {
      const res = await apiGet<ConversationResp[] | { conversations?: ConversationResp[] }>(
        page,
        `${urls.api}/conversations?page_size=100`,
      );
      const stale = conversationList(res.json).filter((c) => (c.topic ?? '').startsWith(NAME_PREFIX));
      for (const conv of stale) {
        await apiDelete(page, `${urls.api}/conversations/${conv.conversation_id}`).catch(() => {});
      }
    } catch {
      /* best-effort — never fail the run over stray test data */
    }
  });

  test('поиск по сообщениям находит сообщение с уникальной меткой и не находит выдуманный запрос', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const uniqueToken = `e2emsgsearch${Date.now()}`;
    const messageText = `Тестовое e2e-сообщение для поиска по чату, метка ${uniqueToken}.`;

    const conversationId = await createOpenChatWithMessage(page, app, chatName, messageText, uniqueToken);

    try {
      await inChatSearchToggle(page).click();
      const searchInput = inChatSearchInput(page);
      await expect(
        searchInput,
        'после клика по иконке поиска должно появиться поле ввода поиска по сообщениям',
      ).toBeVisible({ timeout: 5_000 });

      // ── Positive case: the unique token really is in this conversation ──────
      const foundResponse = waitForMessageSearchResponse(page, conversationId);
      await searchInput.fill(uniqueToken);
      const foundRes = await foundResponse;
      expect(
        foundRes.ok(),
        `поиск по сообщениям (GET /conversations/messages/search) должен вернуть успешный ответ → ${foundRes.status()}`,
      ).toBeTruthy();
      const foundBody = (await foundRes.json()) as SearchMessagesResponse;
      expect(
        (foundBody.messages ?? []).some((m) => (m.content ?? '').includes(uniqueToken)),
        'тело ответа поиска по сообщениям должно содержать сообщение с уникальной меткой',
      ).toBeTruthy();
      await expect(
        messageWithText(page, uniqueToken),
        'сообщение с уникальной меткой должно быть видно в результатах поиска по сообщениям',
      ).toBeVisible({ timeout: 15_000 });

      // ── Negative case: a guaranteed-absent query finds nothing ──────────────
      const noMatchToken = `e2enomatch${Date.now()}`;
      const notFoundResponse = waitForMessageSearchResponse(page, conversationId);
      await searchInput.fill(noMatchToken);
      const notFoundRes = await notFoundResponse;
      expect(
        notFoundRes.ok(),
        'поиск по заведомо отсутствующей строке тоже должен вернуть успешный ответ (пустой результат — не ошибка) → ' +
          `${notFoundRes.status()}`,
      ).toBeTruthy();
      const notFoundBody = (await notFoundRes.json()) as SearchMessagesResponse;
      expect(
        notFoundBody.messages ?? [],
        'тело ответа на заведомо отсутствующий запрос должно быть пустым массивом messages',
      ).toEqual([]);
      await expect(
        messageWithText(page, uniqueToken),
        'после поиска по заведомо отсутствующей строке ранее видимое сообщение должно пропасть из ленты',
      ).toHaveCount(0, { timeout: 15_000 });

      // PRODUCT NOTE (verified against source, not assumed): unlike the
      // sidebar chat-list search and the Agents-panel search — both of which
      // show a "Ничего не найдено" / noMessagesFound caption — the in-chat
      // message search has NO dedicated empty-results text anywhere.
      // chat-main.tsx sets searchResults to `[]` on a zero-match response,
      // and MessagesArea's `showInlineGreeting` (MessagesArea.tsx:228-233)
      // does not special-case isSearchActive, so a 0-result search falls
      // back to rendering the ordinary "new chat" greeting screen instead of
      // any not-found message. t("noResults")/t("noMessagesFound") are only
      // ever rendered in chat-sidebar.tsx (x2) and NotesTab.tsx — confirmed
      // by grepping the whole frontend source; there is no third call site.
      // Not asserted here since there is no such text to assert on — flagged
      // in the delivery report instead of silently assuming otherwise.
      test.info().annotations.push({
        type: 'note',
        description:
          'В отличие от поиска в сайдбаре, поиск по сообщениям внутри чата не показывает никакого поясняющего ' +
          'текста при нулевом результате (ни "Ничего не найдено", ни "Сообщений с ... не найдено") — вместо этого ' +
          'просто показывается обычный экран приветствия нового чата (см. showInlineGreeting в MessagesArea.tsx).',
      });
    } finally {
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });

  test('очистка поля поиска по сообщениям возвращает обычную ленту чата', async ({ page }) => {
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const uniqueToken = `e2emsgsearchclear${Date.now()}`;
    const messageText = `Тестовое e2e-сообщение для очистки поиска, метка ${uniqueToken}.`;

    const conversationId = await createOpenChatWithMessage(page, app, chatName, messageText, uniqueToken);

    try {
      await inChatSearchToggle(page).click();
      const searchInput = inChatSearchInput(page);
      await expect(
        searchInput,
        'после клика по иконке поиска должно появиться поле ввода поиска по сообщениям',
      ).toBeVisible({ timeout: 5_000 });

      // Narrow the view down with a guaranteed-absent query first — the only
      // way to actually PROVE the view changed on clearing, rather than just
      // happening to look the same before and after.
      const noMatchToken = `e2enomatchclear${Date.now()}`;
      const narrowedResponse = waitForMessageSearchResponse(page, conversationId);
      await searchInput.fill(noMatchToken);
      await narrowedResponse;
      await expect(
        messageWithText(page, uniqueToken),
        'поиск по заведомо отсутствующей строке должен скрыть сообщение из ленты',
      ).toHaveCount(0, { timeout: 15_000 });

      // Clearing the field must restore the ordinary (unfiltered) message
      // list. No network call to await here on purpose: chat-main.tsx bails
      // out of the search effect for a query under 3 characters and resets
      // searchResults to null LOCALLY (chat-main.tsx:1443-1446, no request
      // fired) — an auto-retrying `expect` (there is no request in flight to
      // wait for) is exactly the right signal here, not a fixed sleep.
      await searchInput.fill('');
      await expect(
        messageWithText(page, uniqueToken),
        'после очистки поля поиска исходное сообщение должно снова появиться в обычной ленте чата',
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });
});

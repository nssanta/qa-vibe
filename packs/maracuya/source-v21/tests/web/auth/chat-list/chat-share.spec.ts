/**
 * Chat sharing: creating a public read-only share link for a conversation and
 * confirming the resulting URL actually serves the shared content to a
 * completely anonymous visitor (not just that the app shows a success toast).
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiPost, apiDelete } from '../../../../src/inPageApi';

// Chat-list row / context-menu selectors are not in WebApp yet — declared here
// per the porting guide instead of touching src/selectors/web.ts. Verified
// against maracuya_web via the ported source (qa-service Sidebar.ts) and
// ChatMenu.tsx (the "sidebar.shareChat" button / handleShareChat).
const NAME_PREFIX = 'e2e-chat-share-';

function chatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

function chatRow(page: Page, title: string | RegExp): Locator {
  return chatRows(page).filter({ hasText: title });
}

function chatMenuItem(page: Page, label: 'Поделиться чатом'): Locator {
  return page.locator('.mc-menu-item', { hasText: label });
}

async function openChatMenu(page: Page, title: string | RegExp): Promise<void> {
  const row = chatRow(page, title).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
}

/** Minimal shape this file needs from a Conversation — verified against
 *  conversations-service models/conversation.go and models/requests.go. */
interface ConversationResp {
  conversation_id?: string;
  topic?: string;
}

/** Verified against conversations-service models/requests.go ShareLinkResponse. */
interface ShareLinkResponse {
  share_token: string;
  share_url: string;
  is_shared: boolean;
}

/** `GET /conversations` returns a bare array in some builds and `{conversations: []}`
 *  in others (mirrors the dual-shape handling in folder-pin-attach.spec.ts). */
function conversationList(
  json: ConversationResp[] | { conversations?: ConversationResp[] } | null,
): ConversationResp[] {
  if (Array.isArray(json)) return json;
  return json?.conversations ?? [];
}

test.describe('web · список чатов · шаринг чата', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(60_000);
    // Safety net: the test's own `finally` already revokes the share link and
    // deletes the conversation — this only sweeps debris from a crashed run,
    // matched by the unique name prefix. Mirrors chat-delete.spec.ts's
    // afterAll, but goes straight through the API (this file's chats are
    // created via the API too, not via the sidebar rename flow), reusing the
    // worker's already-logged-in shared page.
    const page = authed.page;
    if (!page) return;
    try {
      const res = await apiGet<ConversationResp[] | { conversations?: ConversationResp[] }>(
        page,
        `${urls.api}/conversations?page_size=100`,
      );
      const stale = conversationList(res.json).filter((c) => (c.topic ?? '').startsWith(NAME_PREFIX));
      for (const conv of stale) {
        await apiDelete(page, `${urls.api}/conversations/${conv.conversation_id}/share`).catch(() => {});
        await apiDelete(page, `${urls.api}/conversations/${conv.conversation_id}`).catch(() => {});
      }
    } catch {
      /* best-effort — never fail the run over stray test data */
    }
  });

  test('поделиться чатом создаёт рабочую публичную ссылку', async ({ page, browser }) => {
    test.setTimeout(90_000);
    // Grant BEFORE the share click: handleShareChat's navigator.clipboard.write()
    // throws without permission, and the app treats that as a copy FAILURE
    // (error toast), not success — same ordering requirement as chat-copy.spec.ts.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: urls.web });

    const chatName = `${NAME_PREFIX}${Date.now()}`;
    const messageText = `e2e share content ${Date.now()}`;

    // Created directly via the conversations-service API (not through the UI)
    // so this scenario needs no real inference — the share flow itself never
    // calls an LLM. Fields verified against conversations-service
    // models/requests.go: CreateConversationRequest.topic and
    // CreateMessageRequest.content are the only fields this test needs,
    // everything else on those request structs is optional (user_id /
    // sender_id are resolved server-side from the session).
    const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, {
      topic: chatName,
    });
    expect(created.ok, `создание чата через POST /conversations должно пройти успешно → ${created.status}`).toBeTruthy();
    const conversationId = created.json?.conversation_id ?? '';
    expect(conversationId, 'POST /conversations должен вернуть непустой conversation_id').toBeTruthy();

    try {
      const messageRes = await apiPost(page, `${urls.api}/conversations/${conversationId}/messages`, {
        content: messageText,
      });
      expect(
        messageRes.ok,
        `создание сообщения через POST /conversations/:id/messages должно пройти успешно → ${messageRes.status}`,
      ).toBeTruthy();

      const app = new WebApp(page);
      await page.reload({ waitUntil: 'commit' });
      await app.waitForChatReady();
      await expect(
        chatRow(page, chatName),
        'чат, созданный напрямую через API, должен появиться в сайдбаре после перезагрузки списка',
      ).toBeVisible({ timeout: 15_000 });

      await openChatMenu(page, chatName);
      // Registered BEFORE the click, awaited AFTER — otherwise the response
      // can resolve before the listener attaches (same rule as
      // waitForAskResponse elsewhere in this suite).
      const shareRequest = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith(`/conversations/${conversationId}/share`),
        { timeout: 15_000 },
      );
      await chatMenuItem(page, 'Поделиться чатом').click();
      const shareResponse = await shareRequest;
      expect(
        shareResponse.ok(),
        `POST /conversations/:id/share должен вернуть успешный ответ → ${shareResponse.status()}`,
      ).toBeTruthy();
      const shareBody = (await shareResponse.json()) as ShareLinkResponse;
      expect(shareBody.share_url, 'ответ POST /conversations/:id/share должен содержать непустой share_url').toBeTruthy();

      await expect(
        page.getByText('Ссылка на чат скопирована', { exact: true }),
        'после шаринга должен показаться тост об успешном копировании ссылки',
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByText('Не удалось скопировать ссылку на чат', { exact: true }),
        'не должен показываться тост об ошибке копирования ссылки',
      ).toHaveCount(0);

      // Bonus: read back the clipboard. Unreliable in headless Chromium (can
      // read empty even after a real copy — no focused document), so an empty
      // read is treated as an environment limitation, not a product failure —
      // see chat-copy.spec.ts for the identical caveat.
      await page.bringToFront();
      const clipboardText = await page
        .evaluate(() => navigator.clipboard.readText().catch(() => ''))
        .catch(() => '');
      if (clipboardText.trim().length > 0) {
        expect(clipboardText.trim(), 'буфер обмена должен содержать ту же ссылку, что вернул сервер').toBe(
          shareBody.share_url,
        );
      } else {
        // eslint-disable-next-line no-console
        console.log('[chat-share] clipboard.readText() пуст (headless-ограничение) — доверяем тосту и ответу API');
      }

      // The real proof the link works: open it in a completely clean guest
      // context (no storageState / cookies at all) and confirm the shared
      // content actually renders for an outsider, not just that the app
      // claims success.
      const guestContext = await browser.newContext();
      try {
        const guestPage = await guestContext.newPage();
        const guestApp = new WebApp(guestPage);
        await guestApp.robustGoto(shareBody.share_url);
        await guestApp.acceptCookies();
        await expect(
          guestPage.getByText(messageText),
          'публичная страница шаринга должна показывать содержимое расшаренного чата постороннему пользователю',
        ).toBeVisible({ timeout: 20_000 });
      } finally {
        await guestContext.close();
      }
    } finally {
      // Must not leave a live public share link on prod.
      await apiDelete(page, `${urls.api}/conversations/${conversationId}/share`).catch(() => {});
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });
});

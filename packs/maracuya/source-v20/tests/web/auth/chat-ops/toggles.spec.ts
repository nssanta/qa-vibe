import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this toggles flow, kept local per the port guide.

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await
 * it AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/** Composer tool toggle button ("поиск" | "папки" | "глубокое исследование"). */
function toolToggle(page: Page, name: 'поиск' | 'папки' | 'глубокое исследование'): Locator {
  return page.getByRole('button', { name, exact: true }).first();
}

test.describe('web · действия в чате · переключатели инструментов в поле ввода', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('переключатель "поиск" виден и переключается, если модель его поддерживает', async ({ page }) => {
    // Only the web-search toggle is checked here: "глубокое исследование" is a
    // Plus/Pro-only control (locked/absent for the generic web-auth account), so
    // it is out of scope for this tier-agnostic test. The search toggle itself is
    // aria-disabled when the account's default model has no web search (or a Pro
    // model runs it autonomously) — a valid state — so the visual flip is only
    // exercised when the toggle is actually enabled.
    const search = toolToggle(page, 'поиск');
    await expect(search).toBeVisible();

    if ((await search.getAttribute('aria-disabled')) === 'true') {
      test.info().annotations.push({
        type: 'note',
        description: 'search toggle locked for this account/model — visual flip skipped',
      });
      return;
    }

    // The toggle state is a shared user preference (not reset per new chat) —
    // don't rely on a specific starting value, only that a click flips it, then restore.
    const before = await search.getAttribute('aria-pressed');
    try {
      await search.click();
      await expect(search).toHaveAttribute('aria-pressed', String(before !== 'true'));
    } finally {
      if ((await search.getAttribute('aria-pressed')) !== before) await search.click();
    }
    await expect(search).toHaveAttribute('aria-pressed', before ?? 'false');
  });

  test('отправка сообщения с включённым переключателем "поиск" доходит до ответа', async ({ page }) => {
    requireSpendAllowed(); // a real send with search enabled
    test.setTimeout(120_000);

    const app = new WebApp(page);
    const search = toolToggle(page, 'поиск');
    const searchBefore = await search.getAttribute('aria-pressed');

    try {
      if (searchBefore !== 'true') {
        await search.click();
        await expect(search).toHaveAttribute('aria-pressed', 'true');
      }

      const ask = waitForAskResponse(page);
      await app.sendMessage('Ответь одним словом, без поиска в интернете не нужно: тест');
      const response = await ask;
      expect(response.ok(), `POST .../llm/user/chat/ask (search on) → ${response.status()}`).toBeTruthy();
      await expect(generatingState(page)).toHaveCount(0, { timeout: 90_000 });
      // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
      await app.assertDailyLimitNotReached();

      const replyText = (await lastMessage(page).innerText()).trim();
      expect(replyText.length).toBeGreaterThan(0);
    } finally {
      const searchNow = await search.getAttribute('aria-pressed');
      if (searchNow !== searchBefore) await search.click();
    }
  });
});

import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet } from '../../../../src/inPageApi';

// Not in WebApp — needed only by this billing flow, kept local per the port
// guide. Verified against maracuya_web via the ported source (qa-service
// BillingPanel.ts / ChatPage.ts) and the frontend itself (MessageActions.tsx:
// the "Перегенерировать" action lives on the isUser branch of message actions).

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}
function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}
function regenerateButton(userMessage: Locator): Locator {
  return userMessage.locator('[data-tooltip-content="Перегенерировать"]').last();
}

/**
 * Wait for the chat-completion response. Call BEFORE the send/click, await it
 * AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

interface UsageResponse {
  total?: { rub?: string };
}

/**
 * Billing on regenerate: clicking "Перегенерировать" on the last user message
 * re-runs the ask and must leave a valid per-message cost record behind, same
 * as a fresh send (see credits-deduction.spec.ts, which also carries the
 * wallet-balance-vs-plan-quota finding that applies identically here).
 *
 * Ported from qa-service (BillingPanel.ts / credits-regenerate.spec.ts). A's
 * live run against dev hit one flaky timeout waiting for the cost-breakdown
 * click right after regenerate (main pane briefly showed a blank new-chat
 * screen); an immediate retry passed clean and it did not reproduce. Not
 * quarantined here — B has no such mechanism, and reading the billing record
 * via apiGet (instead of clicking a "$" button and reading a popup) removes
 * the exact UI interaction that flaked. playwright.config.ts also retries
 * every test twice, covering this class of one-off flake regardless.
 */
test.describe('web · биллинг · регенерация списывает средства', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('клик по "Перегенерировать" оставляет валидную, неотрицательную запись о стоимости', async ({ page }) => {
    requireSpendAllowed(); // two real ask calls: the initial send + the regenerate
    test.setTimeout(120_000);

    const app = new WebApp(page);
    await app.startNewChat(); // hygiene — not dependent on prior chat history

    const firstAsk = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    const firstResponse = await firstAsk;
    expect(firstResponse.ok(), `POST .../llm/user/chat/ask → ${firstResponse.status()}`).toBeTruthy();
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // The (only) user message must expose an active "Перегенерировать" action.
    const userMessage = messageContainers(page).first();
    const regenerate = regenerateButton(userMessage);
    await expect(regenerate).toBeVisible();
    await expect(regenerate).toBeEnabled();

    const regenerateAsk = waitForAskResponse(page);
    await regenerate.click();
    const regenerateResponse = await regenerateAsk;
    expect(
      regenerateResponse.ok(),
      `POST .../llm/user/chat/ask (regenerate) → ${regenerateResponse.status()}`,
    ).toBeTruthy();
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // Direct, synchronous billing artefact for the regenerated reply.
    const messageId = await messageContainers(page).last().getAttribute('data-chat-message-id');
    expect(messageId, 'the regenerated reply must carry a data-chat-message-id').toBeTruthy();

    const usage = await apiGet<UsageResponse>(page, `${urls.api}/llm/user/chat/${messageId}/usage`);
    expect(usage.ok, `GET /llm/user/chat/${messageId}/usage → ${usage.status}`).toBeTruthy();
    const totalCost = Number.parseFloat(usage.json?.total?.rub ?? 'NaN');
    expect(
      Number.isFinite(totalCost) && totalCost >= 0,
      `regenerated "Итого" must be a valid non-negative number, got: ${usage.json?.total?.rub}`,
    ).toBeTruthy();

    test.info().annotations.push({
      type: 'note',
      description:
        `cost-breakdown total for the regenerated reply: ${totalCost} ₽ (see credits-deduction.spec.ts ` +
        'for why plan-quota spend often shows 0 here).',
    });
  });
});

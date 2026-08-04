import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet } from '../../../../src/inPageApi';

// Not in WebApp — needed only by this billing flow, kept local per the port
// guide. Verified against maracuya_web via the ported source (qa-service
// BillingPanel.ts) and the frontend itself (store/user/userApi.ts,
// store/message/messageService.ts) for the two endpoints used below.

/** Settings → "Аккаунт и подписки" (default section of a bare /settings). */
function balanceLabel(page: Page): Locator {
  return page.getByText('Баланс', { exact: true });
}
function balanceValue(page: Page): Locator {
  return balanceLabel(page).locator('..').locator('span');
}

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}
function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await it
 * AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

interface BalanceResponse {
  balances?: { currency: string; balance: number }[];
}
interface UsageResponse {
  total?: { rub?: string };
}

/**
 * Billing: sending a real message must leave a valid per-message cost record
 * behind (GET /llm/user/chat/{message_id}/usage), and the wallet balance
 * (GET /payments/user/balance) must stay readable across the spend.
 *
 * Ported from qa-service (BillingPanel.ts / credits-deduction.spec.ts): that
 * version read both figures off the rendered UI (Settings screen, cost-
 * breakdown popup). Here both are read via apiGet, straight from the same
 * endpoints the UI itself calls — no UI text-parsing needed.
 *
 * FINDING (carried over from A, confirmed by reading maracuya_web source):
 * this wallet balance is ONLY the top-up ("purchased") credit bucket
 * (Subscription.tsx: balances.find(b => b.currency === "RUB")) — a normal
 * message send is paid out of the plan's separate monthly quota, which this
 * endpoint does not reflect. So the wallet balance is not expected to
 * decrement here; it is logged as a diagnostic only. The per-message
 * total.rub from /usage is the direct signal that spend was recorded.
 */
test.describe('web · биллинг · отправка сообщения списывает средства', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('отправка реального сообщения оставляет валидную, неотрицательную запись о стоимости', async ({ page }) => {
    requireSpendAllowed(); // sends a real message and gets a real completion
    test.setTimeout(90_000);

    const app = new WebApp(page);

    // The wallet balance panel must actually render before reading it.
    await app.robustGoto('/settings');
    await app.acceptCookies();
    await expect(balanceLabel(page)).toBeVisible();
    await expect(balanceValue(page)).toBeVisible();

    const before = await apiGet<BalanceResponse>(page, `${urls.api}/payments/user/balance`);
    expect(before.ok, `GET /payments/user/balance → ${before.status}`).toBeTruthy();
    const rubBefore = before.json?.balances?.find((b) => b.currency === 'RUB')?.balance ?? 0;
    expect(Number.isFinite(rubBefore), `balance must parse to a number, got: ${rubBefore}`).toBeTruthy();

    // The real spend: a fresh chat (hygiene — not dependent on prior state),
    // one short message, wait for the full reply.
    await app.gotoChat();
    await app.startNewChat();

    const askResponse = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // Direct, synchronous billing artefact for THIS message (unlike the
    // wallet balance, not subject to calculation-service's async reconciliation).
    const messageId = await messageContainers(page).last().getAttribute('data-chat-message-id');
    expect(messageId, 'the assistant reply must carry a data-chat-message-id').toBeTruthy();

    const usage = await apiGet<UsageResponse>(page, `${urls.api}/llm/user/chat/${messageId}/usage`);
    expect(usage.ok, `GET /llm/user/chat/${messageId}/usage → ${usage.status}`).toBeTruthy();
    const totalCost = Number.parseFloat(usage.json?.total?.rub ?? 'NaN');
    expect(
      Number.isFinite(totalCost) && totalCost >= 0,
      `"Итого" must be a valid non-negative number, got: ${usage.json?.total?.rub}`,
    ).toBeTruthy();

    const after = await apiGet<BalanceResponse>(page, `${urls.api}/payments/user/balance`);
    expect(after.ok, `GET /payments/user/balance → ${after.status}`).toBeTruthy();
    const rubAfter = after.json?.balances?.find((b) => b.currency === 'RUB')?.balance ?? 0;

    test.info().annotations.push({
      type: 'note',
      description:
        `wallet balance: before=${rubBefore} ₽, after=${rubAfter} ₽ (not expected to move — plan-quota ` +
        `spend is a separate bucket, see the finding above); cost-breakdown total for this message=${totalCost} ₽ ` +
        '(often 0 for quota-covered messages on a subscribed account).',
    });
  });
});

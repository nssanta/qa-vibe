import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this billing flow, kept local per the port
// guide. Verified against maracuya_web via the ported source (qa-service
// BillingPanel.ts).

function topUpButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Пополнить' });
}
function topUpDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Пополните свой аккаунт' });
}
function topUpDescription(page: Page): Locator {
  return topUpDialog(page).getByText('Выберите сумму для пополнения баланса.');
}
/** Package buttons (amount + "Мгновенное пополнение") — matched by a digit in
 * the accessible name, which also excludes the dialog's "Отмена" button. */
function topUpPackageButtons(page: Page): Locator {
  return topUpDialog(page).getByRole('button', { name: /\d/ });
}

/**
 * Billing: the "Пополнить" button on Settings → "Аккаунт и подписки" opens
 * the top-up amount dialog with visible packages.
 *
 * Ported from qa-service (BillingPanel.ts / payment-popup.spec.ts) — only the
 * modal-open half of A's spec. This is read-only from a spend point of view
 * (no payment session is initiated, no card entry), so it runs unconditionally
 * — no requireSpendAllowed() gate, per this cluster's scope ("без оплаты").
 *
 * SKIPPED (not ported): A's second test went on to click a package and assert
 * the flow reaches the real Tinkoff payment form (widget/iframe), stopping
 * short of card entry. A found this blocked on dev by two stacked issues: (1)
 * Tinkoff credentials not configured on that stand — POST /payments/user/topup
 * → 400 "tinkoff init: tinkoff credentials are not configured"; (2) a
 * maracuya_web front-end bug (TinkoffPaymentModal.tsx) where a failed
 * initiatePayment() sets mode to "error" but no JSX branch renders it — the
 * modal is left a silent empty overlay. Both findings are dev-specific and
 * unverified against prod; reaching that screen also means actually calling
 * POST /payments/user/topup, i.e. initiating a real payment session — closer
 * to a spend action than "open a modal". Not porting it avoids guessing prod
 * behaviour (dev's blockers may or may not apply) or firing a real payment
 * init on every run; flagging this for a decision instead of guessing.
 */
test.describe('web · биллинг · попап пополнения баланса', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('"Пополнить" открывает диалог выбора суммы с видимыми пакетами', async ({ page }) => {
    test.setTimeout(30_000);

    const app = new WebApp(page);
    await app.robustGoto('/settings');
    await app.acceptCookies();

    await expect(topUpButton(page)).toBeVisible();
    await topUpButton(page).click();

    // Packages load asynchronously (getTopUpPackages(), a skeleton placeholder
    // meanwhile) — wait via auto-retrying expect, not a one-shot .count().
    await expect(topUpDialog(page)).toBeVisible();
    await expect(topUpDescription(page)).toBeVisible();
    await expect(topUpPackageButtons(page).first()).toBeVisible({ timeout: 10_000 });
    const packageCount = await topUpPackageButtons(page).count();
    expect(packageCount, 'at least one top-up package must be visible').toBeGreaterThan(0);
  });
});

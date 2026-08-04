import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth, requireSpendAllowed } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiPost } from '../../../../src/inPageApi';

/**
 * Billing: the top-up catalogue and the payment hand-off, WITHOUT paying.
 *
 * How far this goes, and why it stops there. Real payments run through
 * Robokassa/T-Bank, and payment-service is not one of our repositories — we have
 * no shop signing secret, so the one way to prove "money arrived, balance grew"
 * without spending money (replaying a signed provider callback) is closed to us.
 * Card entry itself happens on the provider's own page. So the honest boundary is:
 * everything up to the point where the provider takes over is covered here, and
 * the actual charge is a manual check. This is stated plainly in QA_GUIDE.md and
 * in suite-manifest.json (`payment-beyond-form`) rather than left implied.
 *
 * The two tests are split by SIDE EFFECT, not by convenience:
 *  - the catalogue test only reads, so it runs on every pass;
 *  - initiating a top-up creates a real payment intent on prod (a pending record
 *    in the payment provider and in our own history), which is a write, so it sits
 *    behind requireSpendAllowed() even though no money moves. tests/web/auth/
 *    billing/payment-popup.spec.ts already flagged this exact call as "closer to a
 *    spend action than opening a modal" and deliberately left it unported.
 */

/**
 * A top-up bundle as the product ACTUALLY returns it.
 *
 * Field names taken from the frontend's own model (maracuya_web
 * src/store/user/types.ts `TopUpPackage`), not from the gateway's swagger
 * annotations: `internal/apidocs/payments.go` still documents `amount_usd` /
 * `credits_gt`, while prod serves `amount_rub` / `price_label`. Trusting the
 * swagger here is what made the first run of this test fail on `undefined`.
 */
interface TopupPackage {
  id?: string;
  amount_rub?: number;
  price_label?: string;
  popular?: boolean;
}

interface CreatedPayment {
  payment_id?: string;
  payment_url?: string;
  status?: string;
  amount?: number;
  amount_usd?: number;
  currency?: string;
  widget?: { provider?: string; mode?: string } | null;
}

/** `GET /payments/topup-packages` — the purchasable bundles shown in the dialog. */
async function topupPackages(page: Page): Promise<TopupPackage[]> {
  const res = await apiGet<{ packages?: TopupPackage[] }>(page, `${urls.api}/payments/topup-packages`);
  expect(res.ok, `GET /payments/topup-packages должен отвечать успехом, получили статус ${res.status}`).toBe(true);
  return res.json?.packages ?? [];
}

test.describe('web · биллинг · пополнение до платёжной формы', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test('каталог пакетов пополнения доступен и совпадает с тем, что показывает диалог', async ({ page }) => {
    test.setTimeout(90_000);
    const app = new WebApp(page);

    const packages = await topupPackages(page);
    expect(
      packages.length,
      'каталог пакетов пополнения не должен быть пустым — иначе пользователю нечего выбрать в диалоге',
    ).toBeGreaterThan(0);
    for (const pkg of packages) {
      expect(
        pkg.amount_rub ?? 0,
        `у пакета "${pkg.id ?? '?'}" должна быть положительная сумма в рублях, получили ${pkg.amount_rub}`,
      ).toBeGreaterThan(0);
      expect(
        (pkg.price_label ?? '').trim(),
        `у пакета "${pkg.id ?? '?'}" должна быть подпись с ценой — её показывают пользователю в диалоге`,
      ).not.toBe('');
    }

    // Cross-check the UI against the API rather than trusting either alone: a
    // dialog rendering amounts the backend does not sell (or missing ones it
    // does) is exactly the kind of drift a UI-only or API-only test misses.
    await app.robustGoto('/settings');
    await app.acceptCookies();
    await page.getByRole('button', { name: 'Пополнить' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Пополните свой аккаунт' });
    await expect(dialog, 'диалог пополнения должен открыться по кнопке «Пополнить»').toBeVisible({ timeout: 20_000 });

    // Wait for the amount buttons themselves before reading the dialog's text.
    // The dialog renders its heading first and fills the packages in afterwards,
    // so reading innerText right after it becomes visible catches only
    // "Пополните свой аккаунт … Отмена" and the comparison below fails on a
    // dialog that was merely still loading. Matched by a digit in the accessible
    // name, the same way tests/web/auth/billing/payment-popup.spec.ts does.
    const packageButtons = dialog.getByRole('button', { name: /\d/ });
    await expect(
      packageButtons.first(),
      'в диалоге пополнения должны отрисоваться кнопки с суммами',
    ).toBeVisible({ timeout: 20_000 });

    // Compared by the bare digits of the amount, not by price_label verbatim:
    // the label carries formatting (currency sign, non-breaking spaces) that the
    // dialog is free to render differently, while the number itself must match.
    const dialogDigits = (await dialog.innerText()).replace(/\s+/g, '');
    for (const pkg of packages) {
      const amount = String(Math.round(pkg.amount_rub ?? 0));
      expect(
        dialogDigits,
        `сумма пакета ${amount} ₽ (${pkg.price_label ?? '?'}) из каталога API должна быть показана в диалоге ` +
          `пополнения; в диалоге сейчас: ${dialogDigits}`,
      ).toContain(amount);
    }

    await page.keyboard.press('Escape');
    await expect(dialog, 'диалог пополнения должен закрываться по Escape').toBeHidden({ timeout: 10_000 });
  });

  test('создание платежа возвращает ссылку на платёжную форму провайдера', async ({ page }) => {
    // Not a money spend, but a WRITE: this creates a real pending payment intent
    // on prod, so it is gated like one. See the file docstring.
    requireSpendAllowed();
    test.setTimeout(90_000);

    const packages = await topupPackages(page);
    // Smallest bundle on purpose: this creates a REAL pending payment intent, so
    // keep the amount on the intent as small as the product allows.
    const smallest = [...packages].sort((a, b) => (a.amount_rub ?? 0) - (b.amount_rub ?? 0))[0];
    expect(smallest?.amount_rub ?? 0, 'нужен хотя бы один пакет с суммой, чтобы инициировать платёж').toBeGreaterThan(0);

    // Body shape from the frontend's own CreateTopUpRequest (types.ts): `amount`
    // plus optional currency/provider/description.
    const res = await apiPost<CreatedPayment>(page, `${urls.api}/payments/user/topup`, {
      amount: smallest?.amount_rub,
      description: 'e2e top-up hand-off check (не оплачивается)',
    });

    // A 400 here is a real, reportable finding, not a flaky test: it is what a
    // stand with unconfigured provider credentials returns, and it means users
    // cannot pay at all. Surface the body so the reason is in the report.
    expect(
      res.ok,
      `POST /payments/user/topup должен создать платёж, получили статус ${res.status}; ` +
        `ответ: ${JSON.stringify(res.json)}. Статус 400 обычно означает, что на стенде не настроены ` +
        'реквизиты платёжного провайдера — тогда оплата не работает и для реальных пользователей',
    ).toBe(true);

    const payment = res.json;
    expect(payment?.payment_id, 'у созданного платежа должен быть идентификатор').toBeTruthy();

    // Either hand-off shape is valid: a redirect URL, or an embedded widget
    // payload. What matters is that the user gets SOMEWHERE to pay.
    const handOff = payment?.payment_url || payment?.widget?.provider;
    expect(
      handOff,
      `платёж должен вернуть способ оплаты — ссылку payment_url или данные виджета; получили: ${JSON.stringify(payment)}`,
    ).toBeTruthy();

    if (payment?.payment_url) {
      expect(
        () => new URL(payment.payment_url as string),
        `payment_url должен быть корректным адресом, получили "${payment.payment_url}"`,
      ).not.toThrow();
    }

    // Deliberately NOT navigating to the provider's page and NOT paying: the
    // charge itself stays a manual check (see the file docstring).
  });
});

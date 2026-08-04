import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
function settingsNavItem(
  page: Page,
  name: 'Аккаунт и подписки' | 'Язык' | 'Оформление' | 'Документы' | 'Поддержка и контакты',
): Locator {
  return page.getByRole('button', { name, exact: true }).first();
}

async function gotoSupportSettings(page: Page): Promise<void> {
  const app = new WebApp(page);
  await app.robustGoto('/settings?section=support');
  await app.acceptCookies();
}

function supportContactButton(page: Page, channel: 'Telegram' | 'Whatsapp' | 'Email'): Locator {
  return page.getByRole('button', { name: `Продолжить с ${channel}` });
}

test.describe('web · страница поддержки', () => {
  test('открывается кликом из настроек и напрямую по URL', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    await app.settingsButton().click();
    // Clicking "Settings" from chat lands on a bare /settings (no section=
    // query) — the specific section is set by clicking the left-nav item below.
    await expect(page).toHaveURL(/\/settings/);

    await settingsNavItem(page, 'Поддержка и контакты').click();
    await expect(page).toHaveURL(/\/settings\?section=support/);
    for (const channel of ['Telegram', 'Whatsapp', 'Email'] as const) {
      await expect(supportContactButton(page, channel)).toBeVisible();
    }

    // Direct URL navigation (without going through chat/settings first) works too.
    await gotoSupportSettings(page);
    await expect(page).toHaveURL(/\/settings\?section=support/);
  });

  test('реквизиты юрлица и все три канала поддержки видны и кликабельны', async ({ page }) => {
    await gotoSupportSettings(page);

    // Legal entity details (see Support.tsx LEGAL_INFO).
    await expect(page.getByText('ООО «Кениг Евро Ассистанс»')).toBeVisible();
    await expect(page.getByText('3905056291', { exact: true })).toBeVisible(); // INN
    await expect(page.getByText('Kea@maracuya.ru')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Копировать' }).first()).toBeVisible();

    // All three support channels — visible and clickable (not disabled).
    for (const channel of ['Telegram', 'Whatsapp', 'Email'] as const) {
      const button = supportContactButton(page, channel);
      await expect(button, `support button "${channel}"`).toBeVisible();
      await expect(button).toBeEnabled();
    }
  });

  test('Telegram и Whatsapp открывают внешнюю ссылку в новой вкладке', async ({ page, context }) => {
    await gotoSupportSettings(page);

    const [tgPopup] = await Promise.all([context.waitForEvent('page'), supportContactButton(page, 'Telegram').click()]);
    await expect.poll(() => tgPopup.url()).toMatch(/^https:\/\/t\.me\//);
    await tgPopup.close();

    const [waPopup] = await Promise.all([context.waitForEvent('page'), supportContactButton(page, 'Whatsapp').click()]);
    // wa.me redirects to api.whatsapp.com/send/... — accept either domain.
    await expect.poll(() => waPopup.url()).toMatch(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//);
    await waPopup.close();
  });

  test('Email не уводит со страницы поддержки', async ({ page }) => {
    await gotoSupportSettings(page);

    const emailButton = supportContactButton(page, 'Email');
    // The button is present and interactive (not removed, not disabled).
    await expect(emailButton).toBeVisible();
    await expect(emailButton).toBeEnabled();

    // The front implements the Email click as window.location.href = "mailto:…"
    // (a plain button, NOT an <a href>) — i.e. not an SPA navigation, the
    // browser hands mailto off to an external mail client and the page stays
    // put. LIMITATION: since this is a JS-driven transition with no href,
    // headless has nothing to observe for "mail actually opened" — the only
    // thing reliably checkable is that the SPA did not navigate away from the
    // support page. NOTE (bug found while porting this spec from A, kept as an
    // observation, not fixed here): the legal-entity email shown on this page
    // is Kea@maracuya.ru, but Support.tsx wires the Email button's mailto to a
    // different address (Hello@maracuya.ru) — a real display/action mismatch.
    // This test intentionally does not assert on the mailto target (it is not
    // observable headless); it only documents the SPA-navigation behavior, same
    // as in A.
    await emailButton.click();
    await expect(page).toHaveURL(/\/settings\?section=support/);
    await expect(emailButton).toBeVisible();
  });
});

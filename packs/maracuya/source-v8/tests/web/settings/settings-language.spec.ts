import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
async function gotoSettings(page: Page): Promise<void> {
  const app = new WebApp(page);
  await app.robustGoto('/settings');
  await app.acceptCookies();
}

function settingsTab(page: Page, name: 'language' | 'appearance'): Locator {
  const patterns: Record<'language' | 'appearance', RegExp> = {
    language: /^(Язык|Language)$/,
    appearance: /^(Персонализация|Personalization)$/,
  };
  return page.getByRole('button', { name: patterns[name] }).first();
}

function languageOption(page: Page, endonym: string): Locator {
  return page.getByText(endonym, { exact: true }).first();
}

/**
 * "Settings → Language" is available to a guest without signing in. The
 * interface language is stored not only in the browser context but also on the
 * guest account itself (the backend syncs the language field on selection) —
 * so each test explicitly picks the language it needs before asserting, rather
 * than trusting whatever state the previous run left, and `afterEach` always
 * restores Russian so it does not leak into other tests/QA sessions sharing
 * the same guest account.
 */
test.describe('web · гостевые настройки · переключение языка', () => {
  test.beforeEach(async ({ page }) => {
    await gotoSettings(page);
    await expect(settingsTab(page, 'language')).toBeVisible({ timeout: 20_000 });
    await settingsTab(page, 'language').click();
  });

  test.afterEach(async ({ page }) => {
    const ru = languageOption(page, 'Русский');
    if (await ru.isVisible().catch(() => false)) {
      await ru.click().catch(() => {});
    }
  });

  test('выбор "Русский" показывает интерфейс настроек на русском', async ({ page }) => {
    await languageOption(page, 'Русский').click();

    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible();
    await expect(settingsTab(page, 'appearance')).toHaveText('Персонализация');
    await expect(page.getByRole('button', { name: 'Войти' }).first()).toBeVisible();
  });

  test('выбор "English" показывает интерфейс настроек на английском', async ({ page }) => {
    await languageOption(page, 'English').click();

    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(settingsTab(page, 'appearance')).toHaveText('Personalization');
    await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
  });

  test('переключение RU↔EN происходит мгновенно, без перезагрузки страницы', async ({ page }) => {
    const urlBefore = page.url();

    await languageOption(page, 'English').click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(page.url()).toBe(urlBefore);

    await languageOption(page, 'Русский').click();
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible();
    expect(page.url()).toBe(urlBefore);
  });
});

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

function themeButton(page: Page, mode: 'light' | 'dark'): Locator {
  const patterns: Record<'light' | 'dark', RegExp> = {
    light: /^(Светлая|Light)$/,
    dark: /^(Тёмная|Dark)$/,
  };
  return page.getByRole('button', { name: patterns[mode] }).first();
}

/**
 * "Settings → Appearance" is available to a guest without signing in. Unlike
 * the language, the theme is stored only in the browser context's localStorage
 * (`theme-mode`) and is not persisted on the guest account server-side — no
 * risk of leaking between tests/QA sessions through the shared guest account.
 * Even so, each test explicitly sets the starting theme before asserting,
 * rather than trusting whatever state the previous run left.
 */
test.describe('web · гостевые настройки · переключение темы', () => {
  test.beforeEach(async ({ page }) => {
    await gotoSettings(page);
    await expect(settingsTab(page, 'appearance')).toBeVisible({ timeout: 20_000 });
    await settingsTab(page, 'appearance').click();
    await expect(themeButton(page, 'dark')).toBeVisible();
  });

  test('переключение на тёмную тему меняет data-theme/class у <html>', async ({ page }) => {
    await themeButton(page, 'dark').click();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem('theme-mode'))).toBe('night');
  });

  test('переключение на светлую тему восстанавливает светлую схему', async ({ page }) => {
    // First force dark so the switch-to-light check is meaningful regardless
    // of the guest's starting state.
    await themeButton(page, 'dark').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

    await themeButton(page, 'light').click();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem('theme-mode'))).toBe('light');
  });

  test('выбранная тема сохраняется после перезагрузки страницы', async ({ page }) => {
    await themeButton(page, 'dark').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

    // robustReload rides out the same cold-load stall as robustGoto: a bare
    // page.reload({ waitUntil: 'domcontentloaded' }) can block on the SPA bundle
    // instead of just the raw HTML parse, and re-reloads if the appearance panel
    // (proven by the "light" button) has not come back up.
    await new WebApp(page).robustReload(themeButton(page, 'light'));

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
    expect(await page.evaluate(() => localStorage.getItem('theme-mode'))).toBe('night');

    // Restore the light theme so the guest account is left clean after this test.
    await expect(themeButton(page, 'light')).toBeVisible();
    await themeButton(page, 'light').click();
  });
});

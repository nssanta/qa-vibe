import { test, expect, requireAdminAuth } from '../../src/fixtures/admin';
import { urls } from '../../src/config';

test.describe('admin · контроль доступа', () => {
  test('доступ к дашборду без аутентификации перенаправляет на /login', async ({ browser }) => {
    // Fresh context WITHOUT the admin fixture's seeded refresh token — this must be
    // a genuinely UNauthenticated visit so DashboardLayout's /admin/me check fails
    // and the app hard-redirects to /login. (The default `page` fixture seeds a
    // fresh admin token, which would keep us on the dashboard.)
    const context = await browser.newContext({ baseURL: urls.admin });
    try {
      const page = await context.newPage();
      await page.goto('/dashboard/users', { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'Войти' })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe('admin · аутентифицированный дашборд', () => {
  test.beforeEach(() => requireAdminAuth());

  test('дашборд загружается с пунктом навигации "Пользователи"', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('button', { name: 'Пользователи' })).toBeVisible({ timeout: 15_000 });
  });

  test('список пользователей доступен и позволяет поиск', async ({ page }) => {
    await page.goto('/dashboard/users', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/dashboard\/users/);
    // Two search inputs exist ("Поиск..." and "Поиск") — take the first so the
    // presence check isn't a strict-mode violation.
    await expect(page.getByPlaceholder('Поиск').first()).toBeVisible({ timeout: 15_000 });
  });
});

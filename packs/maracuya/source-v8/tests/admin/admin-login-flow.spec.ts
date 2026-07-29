import { test, expect } from '../../src/fixtures/admin';
import { urls } from '../../src/config';

// Real QA-admin credentials — env only, no fallback defaults (these are secrets).
// Separate pair from E2E_ADMIN_TOKEN: that one seeds a refresh token straight into
// sessionStorage (see src/fixtures/admin.ts) and never touches the login form,
// while this scenario must go through the actual form end to end.
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL?.trim() || '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD?.trim() || '';

test.describe('admin · полный вход через форму', () => {
  test.beforeEach(() => {
    if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
      throw new Error('[PRECHECK_ADMIN_AUTH] E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD are required');
    }
  });

  test('реальные учётные данные проводят через форму к дашборду', async ({ browser }) => {
    // Fresh context, not the admin fixture's `page`: that fixture seeds
    // adminRefreshToken from E2E_ADMIN_TOKEN (if set), but this scenario must
    // exercise the login form itself, not the token-injection shortcut. baseURL
    // is passed explicitly — browser.newContext() does not inherit the project's
    // `use.baseURL`, only the built-in `page` fixture does.
    const context = await browser.newContext({ baseURL: urls.admin });
    try {
      const page = await context.newPage();
      await page.goto('/login', { waitUntil: 'domcontentloaded' });

      await page.getByPlaceholder('User@gmail.com').fill(ADMIN_EMAIL);
      await page.getByPlaceholder('••••••').fill(ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'Войти' }).click();

      // The real gateway authenticates; the app navigates away from /login to the dashboard.
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Пользователи' })).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});

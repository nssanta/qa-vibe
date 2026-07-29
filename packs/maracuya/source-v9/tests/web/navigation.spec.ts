import { test, expect } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';

test.describe('web · публичные маршруты и навигация', () => {
  test('корень перенаправляет на /chat', async ({ page }) => {
    await new WebApp(page).robustGoto('/');
    await expect(page).toHaveURL(/\/chat/);
  });

  for (const path of ['/terms', '/privacy', '/rules']) {
    test(`${path} отображает контент`, async ({ page }) => {
      const app = new WebApp(page);
      await app.robustGoto(path);
      await app.acceptCookies();
      // A legal page has real prose — assert a substantial amount of visible text.
      await expect
        .poll(async () => (await page.locator('body').innerText()).trim().length, { timeout: 15_000 })
        .toBeGreaterThan(200);
    });
  }

  test('неизвестный маршрут показывает страницу "не найдено"', async ({ page }) => {
    const app = new WebApp(page);
    await app.robustGoto('/definitely-not-a-real-route-xyz');
    await app.acceptCookies();
    // NotFound renders something other than the chat composer.
    await expect(app.composer()).toHaveCount(0);
    await expect(page.locator('body')).not.toBeEmpty();
  });
});

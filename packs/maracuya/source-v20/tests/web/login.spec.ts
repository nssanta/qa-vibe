import { test, expect } from '../../src/fixtures/web';
import { WebApp, SOCIAL_BUTTONS } from '../../src/selectors/web';
import { auth } from '../../src/config';

test.describe('web · страница входа', () => {
  test('отображает полный набор элементов авторизации', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await expect(app.loginTitle()).toBeVisible();
    await expect(app.identifierInput()).toBeVisible();
    await expect(app.continueButton()).toBeVisible();

    for (const label of SOCIAL_BUTTONS) {
      await expect(app.socialButton(label), `social button "${label}"`).toBeVisible();
    }

    await expect(page.getByRole('link', { name: /terms|условия/i }).or(page.locator('a[href="/terms"]'))).toBeVisible();
    await expect(page.locator('a[href="/privacy"]')).toBeVisible();
  });

  test('пустая отправка не переводит на шаг ввода кода', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await app.continueButton().click();
    // Still on the identifier step — no OTP "Назад" control appears.
    await expect(app.identifierInput()).toBeVisible();
    await expect(app.otpStep()).toHaveCount(0);
  });

  test('валидный email переводит на шаг ввода кода подтверждения', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await app.fillIdentifier(auth.userEmail);
    await app.continueButton().click();

    // POST /users/login/code succeeds → the 6-digit code step (with a "Назад" control) mounts.
    await expect(app.otpStep()).toBeVisible({ timeout: 15_000 });
  });
});

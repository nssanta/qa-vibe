import { test, expect } from '../../src/fixtures/telegram';

test.describe('telegram · запуск мини-приложения @smoke', () => {
  test('запускается в контексте Telegram вместо перенаправления на бота', async ({ page, tma }) => {
    await tma.goto('/telegram');
    // The app must NOT bounce to t.me/<bot> when launch params are present.
    await page.waitForTimeout(4000);
    const url = new URL(page.url());
    expect(url.host, 'must stay on the mini app, not redirect to Telegram').toBe('telegram.maracuya.ru');
    expect(url.pathname).toBe('/telegram');

    // React actually mounted.
    await expect(page.locator('#root')).not.toBeEmpty();
  });

  test('инициирует обмен авторизацией мини-приложения с живым gateway', async ({ page, tma }) => {
    const authResponse = page.waitForResponse(
      (r) => r.url().includes('/users/miniapp/auth') && r.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await tma.goto('/telegram');

    const res = await authResponse;
    // Live gateway is reached; it rejects the fabricated (unsigned) launch data.
    expect([400, 401, 403]).toContain(res.status());
  });

  test('не достигает экрана авторизованного чата с невалидными launch-данными', async ({ page, tma }) => {
    await tma.goto('/telegram');
    await page.waitForTimeout(5000);
    // No valid session → the guarded /chat route is never entered.
    expect(new URL(page.url()).pathname).not.toBe('/chat');
    // And no chat composer is present.
    await expect(page.getByPlaceholder(/Помаракуем|Ask Maracuy/)).toHaveCount(0);
  });
});

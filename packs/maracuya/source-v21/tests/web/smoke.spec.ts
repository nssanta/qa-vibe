import { test, expect } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';

test.describe('web · дымовой тест @smoke', () => {
  test('гость попадает на /chat с интерактивным полем ввода', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();

    // Prod serves the title in Cyrillic ("Маракуйя …"); accept either spelling so
    // a rename between Latin/Cyrillic doesn't break the smoke check.
    await expect(page).toHaveTitle(/маракуйя|maracuya/i);
    expect(new URL(page.url()).pathname).toBe('/chat');
    await app.waitForChatReady();
  });

  test('основные элементы управления чатом присутствуют и активны', async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    await expect(app.newChatButton()).toBeVisible();
    await expect(app.settingsButton()).toBeVisible();
    await expect(app.sidebarTab('Чаты')).toBeVisible();
    await expect(app.sidebarTab('Агенты')).toBeVisible();
    await expect(app.sidebarTab('Папки')).toBeVisible();
    await expect(app.sendButton()).toBeVisible();
    await expect(app.modelToggle()).toBeEnabled();
  });

  test('нет необработанных ошибок страницы при загрузке', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    expect(errors, `page errors:\n${errors.join('\n')}`).toEqual([]);
  });
});

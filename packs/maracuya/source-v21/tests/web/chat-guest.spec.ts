import { test, expect, requireSpendAllowed } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';

test.describe('web · гостевые взаимодействия в чате', () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('вкладки боковой панели переключаются без ошибок', async ({ page }) => {
    const app = new WebApp(page);
    for (const tab of ['Агенты', 'Папки', 'Чаты'] as const) {
      await app.sidebarTab(tab).click();
      await expect(app.sidebarTab(tab)).toBeVisible();
    }
    // Composer stays available after tab churn.
    await expect(app.composer()).toBeVisible();
  });

  test('переключатель модели/агента открывается и показывает список моделей', async ({ page }) => {
    const app = new WebApp(page);
    await app.modelToggle().click();

    const dialog = app.switcherDialog();
    await expect(dialog).toBeVisible();
    // The "Models" section is always present; "Agents" is conditional on availability.
    await expect(dialog.getByText('Модели', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button').first()).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('кнопка нового чата оставляет поле ввода рабочим', async ({ page }) => {
    const app = new WebApp(page);
    await app.newChatButton().click();
    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
  });

  test('гость видит призыв ко входу', async ({ page }) => {
    const app = new WebApp(page);
    await expect(app.loginCta()).toBeVisible();
    await app.loginCta().click();
    await expect(page).toHaveURL(/\/auth\/login/);
  });

  test('ввод текста активирует кнопку отправки', async ({ page }) => {
    const app = new WebApp(page);
    await app.composer().click();
    await app.composer().fill('Привет');
    await expect(page.locator('[data-state="send"]')).toBeEnabled();
  });

  test('гость может отправить сообщение и получить потоковый ответ', async ({ page }) => {
    requireSpendAllowed(); // real chat completion — consumes guest quota
    const app = new WebApp(page);
    await app.composer().click();
    await app.composer().fill('Ответь одним словом: тест');
    await page.locator('[data-state="send"]').click();

    // The composer flips to a generating/stop state, then an assistant reply renders.
    await expect(page.locator('[data-state="generating"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-state="send"]')).toBeVisible({ timeout: 60_000 });
  });
});

import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
function modelOptions(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Change chat agent' }).locator('button[data-bot-id]');
}

function modelOption(page: Page, name: string): Locator {
  return modelOptions(page).filter({ hasText: name });
}

test.describe('web · chat-core · переключатель модели/агента', () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('диалог открывается, показывает список моделей и закрывается по Escape', async ({ page }) => {
    const app = new WebApp(page);
    await app.modelToggle().click();

    const dialog = app.switcherDialog();
    await expect(dialog).toBeVisible();
    // The "Models" section is always present.
    await expect(dialog.getByText('Модели', { exact: true })).toBeVisible();

    const optionCount = await modelOptions(page).count();
    expect(optionCount, 'model list should not be empty').toBeGreaterThan(0);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('текущая модель переключателя присутствует среди вариантов списка', async ({ page }) => {
    const app = new WebApp(page);
    const currentLabel = (await app.modelToggle().innerText()).trim();
    expect(currentLabel.length).toBeGreaterThan(0);

    await app.modelToggle().click();
    await expect(app.switcherDialog()).toBeVisible();

    await expect(modelOption(page, currentLabel).first()).toBeVisible();
  });

  test('выбор модели гостем открывает модалку входа вместо переключения', async ({ page }) => {
    // Real behavior (ChatAgentSwitcher.handleSelectBot): for a guest,
    // useGuestGuard().guard() fires before any selection logic and opens the
    // login modal ("Sign in") — the model itself never changes.
    const app = new WebApp(page);
    const originalLabel = (await app.modelToggle().innerText()).trim();

    await app.modelToggle().click();
    await expect(app.switcherDialog()).toBeVisible();

    // Find the first option whose label differs from the current model.
    const options = modelOptions(page);
    const total = await options.count();
    let clicked = false;
    for (let i = 0; i < total; i += 1) {
      const label = (await options.nth(i).innerText()).trim();
      if (label && label !== originalLabel) {
        await options.nth(i).click();
        clicked = true;
        break;
      }
    }
    expect(clicked, '[GUEST_CATALOG] no alternate model was available to exercise the login gate').toBe(true);

    const authModalTitle = page.getByText('Войдите', { exact: true });
    await expect(authModalTitle).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Отмена' }).click();
    await expect(authModalTitle).toBeHidden();

    // The model stayed the same — the switch really did not happen.
    await expect(app.modelToggle()).toHaveText(originalLabel);
  });
});

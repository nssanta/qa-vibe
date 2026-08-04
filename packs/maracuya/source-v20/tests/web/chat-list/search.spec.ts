import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
function sidebarSearchInput(page: Page): Locator {
  return page.getByPlaceholder('Поиск').first();
}

/** No accessible name in the markup — anchored structurally: last button of the search row's container. */
function sidebarSearchToggle(page: Page): Locator {
  return sidebarSearchInput(page).locator('..').locator('..').getByRole('button').last();
}

function chatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

function noChatSearchResults(page: Page): Locator {
  return page.getByText('Ничего не найдено', { exact: true });
}

test.describe('web · поиск по чатам (гость)', () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('клик по переключателю разворачивает поле поиска и ставит на нём фокус', async ({ page }) => {
    await sidebarSearchToggle(page).click();
    await expect(sidebarSearchInput(page)).toBeVisible();
    await expect(sidebarSearchInput(page)).toBeFocused();
  });

  test('ввод текста в поиск не ломает интерфейс', async ({ page }) => {
    const app = new WebApp(page);
    await sidebarSearchToggle(page).click();
    await sidebarSearchInput(page).fill('несуществующий чат xyz');
    await expect(sidebarSearchInput(page)).toHaveValue('несуществующий чат xyz');
    // Search REALLY ran: a nonexistent query gives a guest 0 chat rows and shows
    // the "Nothing found" empty state (not just "text was typed").
    await expect(chatRows(page)).toHaveCount(0);
    await expect(noChatSearchResults(page)).toBeVisible();
    // Composer stays usable regardless of search results.
    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
  });

  test('повторный клик закрывает и очищает поиск', async ({ page }) => {
    const app = new WebApp(page);
    await sidebarSearchToggle(page).click();
    await sidebarSearchInput(page).fill('тест');
    await expect(sidebarSearchInput(page)).toHaveValue('тест');

    await sidebarSearchToggle(page).click();
    await expect(sidebarSearchInput(page)).toHaveValue('');

    // "New chat" is clickable again after search is closed.
    await app.newChatButton().click();
    await expect(app.composer()).toBeVisible();
  });
});

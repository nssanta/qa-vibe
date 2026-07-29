import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE.
/**
 * Whether the given sidebar tab is active. The front reflects it in the URL:
 * `?tab=agents` / `?tab=folders`; "Чаты" is the default tab (no query param).
 */
function isSidebarTabActive(page: Page, name: 'Чаты' | 'Агенты' | 'Папки'): boolean {
  const tab = new URL(page.url()).searchParams.get('tab');
  if (name === 'Агенты') return tab === 'agents';
  if (name === 'Папки') return tab === 'folders';
  return tab === null || tab === 'chats';
}

test.describe('web · боковая панель списка чатов (гость)', () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('боковая панель по умолчанию развёрнута с основными элементами', async ({ page }) => {
    const app = new WebApp(page);
    await expect(app.settingsButton()).toBeVisible();
    await expect(app.newChatButton()).toBeVisible();
    for (const tab of ['Чаты', 'Агенты', 'Папки'] as const) {
      await expect(app.sidebarTab(tab)).toBeVisible();
    }
  });

  test('вкладки переключаются и отмечают активную (URL ?tab=)', async ({ page }) => {
    const app = new WebApp(page);
    for (const tab of ['Агенты', 'Папки', 'Чаты'] as const) {
      await app.sidebarTab(tab).click();
      await expect(app.sidebarTab(tab)).toBeVisible();
      // Activity is reflected in the URL; poll in case the router updates
      // asynchronously after the click.
      await expect
        .poll(() => isSidebarTabActive(page, tab), {
          message: `tab "${tab}" should become active (URL ?tab=) after the click`,
        })
        .toBe(true);

      for (const other of ['Чаты', 'Агенты', 'Папки'] as const) {
        if (other === tab) continue;
        expect(isSidebarTabActive(page, other), `tab "${other}" should not be active while "${tab}" is`).toBe(false);
      }
    }
  });

  // NB: there is intentionally no "collapse/expand sidebar via rail toggle" test.
  // Verified against live prod (2026-07-24): the product has no working sidebar
  // collapse — the OpenSidebar rail button exists but sits behind pointer-events:none
  // while expanded, and there is no collapse control in the header. The earlier
  // The obsolete never-shipped behaviour was removed from the acceptance suite.
});

import type { Page } from '@playwright/test';
import { test, expect, requireTierAuth, currentTierEmail } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { MODAL_TITLE, type BotTier } from '../../src/tiers';
import { loginViaGrafana } from '../../src/auth/uiLogin';
import { apiGet } from '../../src/inPageApi';

/**
 * Watchable Free-tier scenario in ONE window (mirror of the guest demo, but for a
 * logged-in Free account). The difference from a guest: a Free user is signed in,
 * so gated actions show the real TARIFF upgrade modals (ChoosePlan) instead of the
 * "Войдите" login modal — Plus model → «Доступно в Plus и Pro», Pro model →
 * «Доступно только в Pro», create agent → upgrade. And it shows what Free CAN do:
 * base chat, create folders, change theme/language.
 *
 * Runs only via E2E_DEMO=1 under the web-free project, and self-skips unless a
 * Free session is seeded (E2E_SESSION_FREE — see QA_GUIDE.md).
 */
const DEMO = process.env.E2E_DEMO === '1';
const dwellMs = Math.max(0, Number(process.env.E2E_DEMO_DWELL ?? 2500) || 0);

interface CatalogBot {
  id: string;
  tier?: BotTier;
}

/** Wait for a modal overlay to disappear so it stops intercepting clicks. */
async function waitNoOverlay(page: Page): Promise<void> {
  await page.locator('.modal-overlay-safe').first().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
}

/** First bot of the given model class in the live catalog, or null. */
async function findBot(page: Page, tier: BotTier): Promise<CatalogBot | null> {
  const res = await apiGet<{ bots?: CatalogBot[] }>(page, `${urls.api}/bots/list?page=1&limit=100`);
  if (!res.ok) return null;
  return (res.json?.bots ?? []).find((b) => b.tier === tier) ?? null;
}

test.describe('web · Free — что можно и что под запретом', () => {
  test.describe.configure({ retries: 0 });

  test('free: базовый чат, тарифные модалки, настройки — в одном окне', async ({ page }) => {
    test.skip(!DEMO, 'наглядный сценарий — запускайте через npm run demo:free');
    test.skip(test.info().project.name !== 'web-free', '[N/A] сценарий только для проекта web-free');
    requireTierAuth();
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const html = page.locator('html');
    const notNow = page.getByRole('button', { name: /Не сейчас/i }).first();
    const limitTitle = page.getByText(/лимит сообщений/i);

    await test.step('вход по коду из Grafana', async () => {
      await loginViaGrafana(page, currentTierEmail());
    });

    const closeUpgradeModal = async () => {
      await page.waitForTimeout(dwellMs);
      await notNow.click();
      await waitNoOverlay(page);
    };

    await test.step('0) аккаунт залогинен и на тарифе Free', async () => {
      const res = await apiGet<{ plan?: string }>(page, `${urls.api}/payments/user/subscription`);
      expect(res.ok, `GET /payments/user/subscription → ${res.status}`).toBeTruthy();
      expect(res.json?.plan, 'аккаунт для этого сценария должен быть на плане free').toBe('free');
    });

    await app.gotoChat();
    await app.waitForChatReady();

    await test.step('1) МОЖНО: базовое сообщение → ответ или дневной лимит', async () => {
      await app.sendMessage('Привет! Ответь, пожалуйста, одним словом.');
      const generating = page.locator('[data-state="generating"]');
      await expect(generating.or(limitTitle), 'ответ ИЛИ модалка дневного лимита')
        .toBeVisible({ timeout: 45_000 });
      if (await limitTitle.isVisible().catch(() => false)) {
        await closeUpgradeModal();
      } else {
        await expect(page.locator('[data-state="send"]'), 'ответ пришёл (стрим завершился)')
          .toBeVisible({ timeout: 120_000 });
      }
    });

    await test.step('2) НЕЛЬЗЯ: Plus-модель → «Доступно в Plus и Pro»', async () => {
      const bot = await findBot(page, 'plus');
      test.skip(!bot, 'в каталоге нет plus-модели, чтобы проверить гейт');
      await app.openAgentSwitcher();
      const row = app.switcherDialog().locator(`[data-bot-id="${bot!.id}"]`);
      await row.scrollIntoViewIfNeeded();
      await row.click();
      // Гейт может сработать на выборе или на отправке — отправляем, если не всплыл сразу.
      const gate = page.getByText(MODAL_TITLE.featurePlus);
      if ((await app.switcherDialog().isHidden().catch(() => false)) && (await gate.count()) === 0) {
        await app.sendMessage('тест');
      }
      await expect(gate, 'модалка «Доступно в Plus и Pro»').toBeVisible({ timeout: 15_000 });
      await closeUpgradeModal();
      if (await app.switcherDialog().isVisible().catch(() => false)) await page.keyboard.press('Escape');
    });

    await test.step('3) НЕЛЬЗЯ: Pro-модель → «Доступно только в Pro»', async () => {
      const bot = await findBot(page, 'pro');
      test.skip(!bot, 'в каталоге нет pro-модели, чтобы проверить гейт');
      await app.openAgentSwitcher();
      const row = app.switcherDialog().locator(`[data-bot-id="${bot!.id}"]`);
      // Pro-модели в свитчере могут быть выключены («Скоро») — тогда клик недоступен.
      if ((await row.getAttribute('aria-disabled')) === 'true') {
        await page.keyboard.press('Escape');
        test.info().annotations.push({ type: 'note', description: 'pro-модель выключена («Скоро») — клик недоступен, гейт не проверяем' });
        return;
      }
      await row.scrollIntoViewIfNeeded();
      await row.click();
      const gate = page.getByText(MODAL_TITLE.featurePro);
      if ((await app.switcherDialog().isHidden().catch(() => false)) && (await gate.count()) === 0) {
        await app.sendMessage('тест');
      }
      await expect(gate, 'модалка «Доступно только в Pro»').toBeVisible({ timeout: 15_000 });
      await closeUpgradeModal();
      if (await app.switcherDialog().isVisible().catch(() => false)) await page.keyboard.press('Escape');
    });

    await test.step('4) НЕЛЬЗЯ: создать агента → апгрейд-модалка', async () => {
      await app.sidebarTab('Агенты').click();
      await page.getByRole('button', { name: 'Новый агент' }).first().click();
      // Free при создании агента получает модалку «Доступно в Air, Plus и Pro»
      // (или другой апгрейд-вариант) — но НЕ окно «Войдите».
      await expect(
        page.getByText(/Доступно в Air, Plus и Pro|Доступно в Plus и Pro|Доступно только в Pro/i).first(),
        'апгрейд-модалка (не «Войдите»)',
      ).toBeVisible({ timeout: 10_000 });
      await closeUpgradeModal();
      await app.sidebarTab('Чаты').click();
    });

    await test.step('5) МОЖНО: создать папку (без апгрейда)', async () => {
      await app.sidebarTab('Папки').click();
      await page.getByRole('button', { name: 'Новая папка' }).first().click();
      // Free может создавать папки — открывается форма, а не апгрейд-модалка.
      await expect(notNow, 'не должно быть апгрейд-модалки при создании папки').toBeHidden();
      await page.waitForTimeout(dwellMs);
      await page.keyboard.press('Escape').catch(() => {});
      await app.sidebarTab('Чаты').click();
    });

    await test.step('6) МОЖНО: тема и язык в настройках', async () => {
      await app.settingsButton().click();
      await page.getByRole('button', { name: 'Персонализация' }).first().click();
      const dark = page.getByRole('button', { name: 'Тёмная' }).first();
      const hasThemeCards = await dark.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      if (hasThemeCards) {
        await dark.click();
        await expect(html, 'тёмная тема').toHaveClass(/\bdark\b/);
        await page.waitForTimeout(dwellMs);
        await page.getByRole('button', { name: 'Светлая' }).first().click();
        await expect(html, 'светлая тема').not.toHaveClass(/\bdark\b/);
      }
      await page.getByRole('button', { name: 'Язык' }).first().click();
      await expect(page.getByText('English', { exact: true }).first()).toBeVisible();
    });
  });
});

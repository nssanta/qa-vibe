import type { Page } from '@playwright/test';
import { test, expect, requireTierAuth, requireSpendAllowed, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { MODAL_TITLE, TIER_EXPECTATIONS, type BotTier } from '../../src/tiers';
import { apiGet } from '../../src/inPageApi';

const PROMPT = 'Привет! Ответь одним словом.';

interface CatalogBot {
  id: string;
  tier?: BotTier;
  name?: string;
}

/** Fetch the live agent catalog and return the first bot of the given model class. */
async function findBotByTier(page: Page, tier: BotTier): Promise<CatalogBot | null> {
  const res = await apiGet<{ bots?: CatalogBot[] }>(page, `${urls.api}/bots/list?page=1&limit=100`);
  if (!res.ok) throw new Error(`GET /bots/list → ${res.status}`);
  return (res.json?.bots ?? []).find((b) => b.tier === tier) ?? null;
}

/**
 * Assert that selecting `bot` ends in the upgrade modal with `title`. A gated
 * model row is an enabled button; clicking it fires the plan block, which the
 * app surfaces as the ChoosePlan modal over the (still-open) switcher.
 */
async function expectGate(app: WebApp, botId: string, title: string): Promise<void> {
  await app.gotoChat();
  await app.waitForChatReady();
  await app.openAgentSwitcher();
  const row = app.botRow(botId);
  await row.scrollIntoViewIfNeeded();
  await row.click();
  // If the switcher closed without a modal, the gate fires on send instead.
  if (await app.switcherDialog().isHidden().catch(() => false)) {
    if ((await app.upgradeModalByTitle(title).count()) === 0) {
      await app.sendMessage(PROMPT);
    }
  }
  await expect(app.upgradeModalByTitle(title)).toBeVisible({ timeout: 15_000 });
  await app.dismissTransientOverlays();
}

/** Assert that selecting `bot` and sending succeeds without any upgrade gate. */
async function expectAllowed(page: Page, app: WebApp, botId: string): Promise<void> {
  await app.gotoChat();
  await app.waitForChatReady();
  await app.selectBot(botId);
  await app.sendMessage(PROMPT);
  await expect(app.upgradeModalByTitle(MODAL_TITLE.featurePlus)).toHaveCount(0);
  await expect(app.upgradeModalByTitle(MODAL_TITLE.featurePro)).toHaveCount(0);
  // Request accepted → the composer flips into the generating state.
  await expect(page.locator('[data-state="generating"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-state="generating"]')).toHaveCount(0, { timeout: 90_000 });
}

test.describe('tier · гейтинг доступа к моделям (UI)', () => {
  test.beforeEach(() => {
    requireTierAuth();
    test.setTimeout(120_000);
  });

  test('модель класса plus: заблокирована ниже Plus, разрешена на Plus+', async ({ page }) => {
    const tier = projectTier();
    const app = new WebApp(page);
    const bot = await findBotByTier(page, 'plus');
    expect(bot, '[CATALOG_MISSING_PLUS] live catalog must contain a plus-class model').toBeTruthy();

    const gateTitle = TIER_EXPECTATIONS[tier].plusModelGateTitle;
    if (gateTitle) {
      await expectGate(app, bot!.id, gateTitle);
    } else {
      requireSpendAllowed();
      await expectAllowed(page, app, bot!.id);
    }
  });

  test('модель класса pro: заблокирована ниже Pro, разрешена на Pro', async ({ page }) => {
    const tier = projectTier();
    const app = new WebApp(page);
    const bot = await findBotByTier(page, 'pro');
    expect(bot, '[CATALOG_MISSING_PRO] live catalog must contain a pro-class model').toBeTruthy();

    const gateTitle = TIER_EXPECTATIONS[tier].proModelGateTitle;
    if (gateTitle) {
      await expectGate(app, bot!.id, gateTitle);
    } else {
      requireSpendAllowed();
      await expectAllowed(page, app, bot!.id);
    }
  });
});

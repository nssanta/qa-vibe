import type { Locator, Page } from '@playwright/test';
import { test, expect, requireTierAuth, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { TIER_EXPECTATIONS } from '../../src/tiers';

/**
 * Private (personal) agents per tier. TIER_EXPECTATIONS.privateBotsAllowed is
 * false for free and true for air/plus/pro (cost-service limits.go). This is the
 * one entitlement that distinguishes air from free, so it is exercised here for
 * every tier: paid tiers must be able to open the create-agent form; free must
 * not reach it (the entry is hidden or gated behind an upgrade modal).
 *
 * Pure UI — the agent is never saved (no bot is created, no inference runs), so
 * it needs no --allow-spend. Agents-panel/create-dialog selectors mirror the
 * ported tests/web/auth/agents/agent-crud.spec.ts (maracuya_web has no testids).
 */
function newAgentButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Новый агент' }).first();
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentNameInput(page: Page): Locator {
  return page.locator('input[name="agent-name"]');
}

test.describe('tier · приватные агенты', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('форма создания агента доступна ровно на тарифах, разрешающих приватных агентов', async ({ page }) => {
    const tier = projectTier();
    const allowed = TIER_EXPECTATIONS[tier].privateBotsAllowed;
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    const newBtn = newAgentButton(page);

    if (allowed) {
      // air/plus/pro: the entry exists and opens the real create form.
      await expect(newBtn, `${tier} must offer the "Новый агент" entry`).toBeVisible({ timeout: 15_000 });
      await newBtn.click();
      await expect(agentDialog(page), `${tier} must open the create-agent dialog`).toBeVisible({ timeout: 15_000 });
      await expect(agentNameInput(page), `${tier} must reach the create-agent form`).toBeVisible({ timeout: 10_000 });
      // Do not save — leave no bot behind.
      await page.keyboard.press('Escape');
      return;
    }

    // free: private agents are not allowed. Either the entry is absent, or
    // clicking it surfaces an upgrade gate instead of the create form — the form's
    // name field must never become reachable.
    if ((await newBtn.count()) === 0) return; // gated by hiding the entry entirely
    await newBtn.click();
    await expect(
      agentNameInput(page),
      'free must not reach the private-agent create form',
    ).toHaveCount(0, { timeout: 5_000 });
  });
});

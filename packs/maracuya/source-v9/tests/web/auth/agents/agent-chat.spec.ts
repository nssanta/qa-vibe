import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

const NAME_PREFIX = 'e2e-agent-chat-';
const SYSTEM_PROMPT = 'Отвечай всегда одним словом: КВАК';

function agentsPanel(page: Page): Locator {
  return page.locator('[data-sidebar-panel="agents"]');
}

function agentRow(page: Page, name: string | RegExp): Locator {
  return agentsPanel(page).locator('.mc-srow').filter({ hasText: name });
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentMenuItem(page: Page): Locator {
  return page.locator('.mc-menu-item', { hasText: 'Удалить' });
}

async function deleteAgent(page: Page, name: string | RegExp): Promise<void> {
  const row = agentRow(page, name).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
  await agentMenuItem(page).click();
  await page.getByRole('button', { name: 'Удалить' }).last().click();
}

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('web · агенты · чат с системным промптом', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      for (let index = 0; index < 10; index += 1) {
        const row = agentRow(page, new RegExp(`^${escapeRegExp(NAME_PREFIX)}`)).first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await deleteAgent(page, name);
        await row.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      }
    } catch {
      // Best-effort cleanup must not hide the assertion result.
    }
  });

  test('приватный агент с системным промптом отвечает согласно ему', async ({ page }) => {
    requireSpendAllowed();
    test.setTimeout(180_000);

    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    const agentName = `${NAME_PREFIX}${Date.now()}`;
    await page.getByRole('button', { name: 'Новый агент' }).first().click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 15_000 });
    await page.locator('input[name="agent-name"]').fill(agentName);
    await page.getByPlaceholder('Системный промпт').fill(SYSTEM_PROMPT);
    await agentDialog(page).locator('[data-slot="popover-trigger"]').nth(0).click();
    await page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: 'Maracuya' }).first().click();
    await agentDialog(page).locator('[data-slot="popover-trigger"]').nth(1).click();
    await page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: /Air/i }).first().click();
    await agentDialog(page).getByRole('button', { name: 'Создать чат', exact: true }).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 15_000 });

    const askResponse = waitForAskResponse(page);
    await app.sendMessage('Как дела?');
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();
    await page.waitForTimeout(500);
    await expect
      .poll(async () => (await page.locator('[data-chat-message-id]').last().innerText()).trim(), {
        message: 'wait for the final agent reply, not the transient analysis placeholder',
        timeout: 120_000,
      })
      .toContain('КВАК');
    const replyText = (await page.locator('[data-chat-message-id]').last().innerText()).trim();
    expect(replyText, 'the assistant reply must carry the agent system prompt (word КВАК)').toContain('КВАК');

    await app.sidebarTab('Агенты').click();
    await deleteAgent(page, agentName);
    await expect(agentRow(page, agentName)).toHaveCount(0, { timeout: 15_000 });
  });
});

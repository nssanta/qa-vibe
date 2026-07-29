import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this model-sweep flow, kept local per the port guide.

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await
 * it AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/** All model/agent options in the open switcher dialog (data-bot-id buttons) — WebApp only exposes single-bot lookups (botRow/selectBot). */
function switcherOptions(app: WebApp): Locator {
  return app.switcherDialog().locator('button[data-bot-id]');
}

/**
 * Cap on how many catalog models get a real message per run. The rest of the
 * chat-ops cluster only ever asks the default model or the cheap "Air" one —
 * a full sweep is expensive in quota and time, so this takes the first N
 * options and logs how many of the catalog were actually covered.
 */
const MAX_MODELS = 6;

test.describe('web · действия в чате · перебор моделей', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('короткое сообщение получает непустой ответ на каждой из первых N моделей', async ({ page }) => {
    requireSpendAllowed(); // up to MAX_MODELS real chat completions
    test.setTimeout(10 * 60_000);

    const app = new WebApp(page);

    // Options are runtime-dependent (catalog varies per environment). Collect
    // {index,label} once and drive the sweep BY INDEX — selecting by substring
    // label could grab the wrong row when one name contains another. Index order
    // is stable across reopens (a gated click never re-sorts the list).
    const catalog = await test.step('собрать список моделей', async () => {
      await app.openAgentSwitcher();
      const options = switcherOptions(app);
      await expect(options.first()).toBeVisible({ timeout: 10_000 });
      const total = await options.count();
      const items: { index: number; label: string }[] = [];
      for (let i = 0; i < total; i += 1) {
        const label = (await options.nth(i).innerText()).trim();
        if (label) items.push({ index: i, label });
      }
      await page.keyboard.press('Escape');
      await expect(app.switcherDialog()).toBeHidden({ timeout: 10_000 });
      return items;
    });

    expect(catalog.length, 'model switcher options list should not be empty').toBeGreaterThan(0);

    const toRun = catalog.slice(0, MAX_MODELS);
    // eslint-disable-next-line no-console
    console.log(
      `[web.chat-ops.all-models] sweeping ${toRun.length} of ${catalog.length} models ` +
        `(cap ${MAX_MODELS}): ${toRun.map((m) => m.label).join(', ')}`,
    );

    let swept = 0;
    for (const { index, label } of toRun) {
      // Select the model, skipping ones this account can't actually use (a
      // plus-class model opens the upgrade modal, a pro model is disabled
      // "coming soon"). trySelectModelOption reports whether it really switched —
      // clicking the already-active model is a no-op that also leaves it open.
      const selectable = await test.step(`модель: ${label} — выбрать`, async () => {
        const current = (await app.modelToggle().innerText()).trim();
        if (current === label) return true;
        await app.openAgentSwitcher();
        const option = switcherOptions(app).nth(index);
        await expect(option).toBeVisible({ timeout: 10_000 });
        const ok = await app.trySelectModelOption(option);
        if (ok) await expect(app.modelToggle()).toHaveText(label, { timeout: 10_000 });
        return ok;
      });
      if (!selectable) {
        // eslint-disable-next-line no-console
        console.log(`[web.chat-ops.all-models] модель "${label}" недоступна на этом аккаунте (залочена / "скоро") — пропуск`);
        continue;
      }

      await test.step(`модель: ${label} — сообщение и ответ`, async () => {
        const ask = waitForAskResponse(page);
        await app.sendMessage('Ответь одним словом: тест');
        const response = await ask;
        // Check balance BEFORE asserting ok(): an unfunded account can fail the
        // request itself, so we want a clean skip, not a red on the ok() assert.
        if (await app.insufficientFundsVisible()) {
          throw new Error(`[NO_BALANCE] cannot run model sweep at "${label}"`);
        }
        expect(response.ok(), `POST .../llm/user/chat/ask (model ${label}) → ${response.status()}`).toBeTruthy();
        await expect(generatingState(page)).toHaveCount(0, { timeout: 60_000 });
        // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
        await app.assertDailyLimitNotReached();
        const replyText = (await lastMessage(page).innerText()).trim();
        expect(replyText.length, `assistant reply for model "${label}" should not be empty`).toBeGreaterThan(0);
      });
      swept += 1;
    }

    // Guard against a false-green: if every candidate was gated for this account
    // we exercised nothing — skip rather than pass having sent zero messages.
    if (swept === 0) {
      throw new Error('[NO_USABLE_MODELS] model sweep executed zero models');
    }
  });
});

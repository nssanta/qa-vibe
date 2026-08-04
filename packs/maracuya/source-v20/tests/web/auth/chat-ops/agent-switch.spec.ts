import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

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

function switcherOptions(app: WebApp): Locator {
  return app.switcherDialog().locator('button[data-bot-id]');
}

async function pickDifferentModelOption(
  app: WebApp,
  modelBefore: string,
): Promise<{ locator: Locator; label: string }> {
  const options = switcherOptions(app);
  await expect(options.first()).toBeVisible({ timeout: 10_000 });
  const count = await options.count();

  if (modelBefore !== 'Air') {
    const air = options.filter({ hasText: 'Air' });
    if ((await air.count()) > 0) return { locator: air.first(), label: 'Air' };
  }

  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const label = (await option.innerText()).trim();
    if (label && label !== modelBefore && (await option.getAttribute('aria-disabled')) !== 'true') {
      return { locator: option, label };
    }
  }

  throw new Error('[MODEL_SWITCH_PRECONDITION] no second usable model is available');
}

test.describe('web · действия в чате · смена модели авторизованным пользователем', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.startNewChat();
  });

  test('смена модели закрывает переключатель без окна входа, и выбор сохраняется', async ({ page }) => {
    const app = new WebApp(page);
    const modelBefore = (await app.modelToggle().innerText()).trim();

    await app.openAgentSwitcher();
    const { locator: targetOption, label: targetLabel } = await pickDifferentModelOption(app, modelBefore);
    // The catalog row re-renders while its animation settles; dispatch through
    // the currently attached DOM node so Playwright does not wait on a stability
    // condition that the animated row can never satisfy on the first attempt.
    await targetOption.evaluate((element: HTMLElement) => element.click());

    await expect(page.getByText('Войдите', { exact: true })).toHaveCount(0);
    await expect(app.switcherDialog()).toBeHidden({ timeout: 10_000 });
    await expect(app.modelToggle()).toHaveText(targetLabel, { timeout: 10_000 });
  });

  test('отправка сообщения после смены модели доходит до ответа', async ({ page }) => {
    requireSpendAllowed();
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const modelBefore = (await app.modelToggle().innerText()).trim();
    await app.openAgentSwitcher();
    const { locator: targetOption } = await pickDifferentModelOption(app, modelBefore);
    await targetOption.evaluate((element: HTMLElement) => element.click());
    await expect(app.switcherDialog()).toBeHidden({ timeout: 10_000 });

    const messageCountBefore = await page.locator('[data-chat-message-id]').count();
    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    const response = await ask;
    expect(response.ok(), `POST .../llm/user/chat/ask (after model switch) → ${response.status()}`).toBeTruthy();
    await expect(generatingState(page)).toHaveCount(0, { timeout: 60_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();
    await expect
      .poll(() => page.locator('[data-chat-message-id]').count(), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(messageCountBefore + 2);

    const replyText = (await lastMessage(page).innerText()).trim();
    expect(replyText.length, 'assistant reply should not be empty').toBeGreaterThan(0);
  });
});

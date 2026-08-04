import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

// Agents-tab + create/edit dialog selectors are not in WebApp yet — declared
// here per the porting guide instead of touching src/selectors/web.ts. Verified
// against maracuya_web via the ported source (qa-service AgentsPanel.ts).
const NAME_PREFIX = 'e2e-agent-crud-';
const SYSTEM_PROMPT = 'Отвечай всегда одним словом: КВАК';

function agentsPanel(page: Page): Locator {
  return page.locator('[data-sidebar-panel="agents"]');
}

function agentRow(page: Page, name: string | RegExp): Locator {
  return agentsPanel(page).locator('.mc-srow').filter({ hasText: name });
}

function newAgentButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Новый агент' }).first();
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentNameInput(page: Page): Locator {
  return page.locator('input[name="agent-name"]');
}

function agentSystemPromptInput(page: Page): Locator {
  return page.getByPlaceholder('Системный промпт');
}

function agentProviderTrigger(page: Page): Locator {
  return agentDialog(page).locator('[data-slot="popover-trigger"]').nth(0);
}

function agentModelTrigger(page: Page): Locator {
  return agentDialog(page).locator('[data-slot="popover-trigger"]').nth(1);
}

function agentPopoverOption(page: Page, label: string | RegExp): Locator {
  return page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: label });
}

function agentSaveButton(page: Page): Locator {
  return agentDialog(page).getByRole('button', { name: 'Сохранить', exact: true });
}

function agentCloseDialogButton(page: Page): Locator {
  return agentDialog(page).getByRole('button', { name: 'Закрыть' });
}

function agentSaveSuccessToast(page: Page): Locator {
  return page.getByText('Агент успешно сохранён');
}

function agentUpdateSuccessToast(page: Page): Locator {
  return page.getByText('Агент успешно изменен');
}

function agentMenuItem(page: Page, label: 'Удалить'): Locator {
  return page.locator('.mc-menu-item', { hasText: label });
}

function agentDeleteConfirmButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Удалить' }).last();
}

async function openAgentRowMenu(page: Page, name: string | RegExp): Promise<void> {
  const row = agentRow(page, name).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
}

async function deleteAgent(page: Page, name: string | RegExp): Promise<void> {
  await openAgentRowMenu(page, name);
  await agentMenuItem(page, 'Удалить').click();
  await agentDeleteConfirmButton(page).click();
}

/**
 * An option in the "Change chat agent" switcher dialog, filtered by visible
 * name. WebApp only exposes `botRow(botId)` (by data-bot-id) and
 * `switcherDialog()` — pass that dialog Locator in, filtering by name is the
 * only bit missing.
 */
function switcherOption(dialog: Locator, name: string | RegExp): Locator {
  return dialog.locator('button[data-bot-id]').filter({ hasText: name });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Serial: the tests below are sequential steps of ONE scenario (create → edit
// → delete) over the same agent — each test gets a fresh `page` fixture (same
// underlying authed session), but relies on data the previous step left behind.
test.describe.serial('web · агенты · CRUD', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  const agentName = `${NAME_PREFIX}${Date.now()}`;

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    // Safety net: sweep any agent left over if a step failed before its own
    // delete step. Reuses the worker's already-logged-in shared page instead of
    // a fresh context with an injected cookie (see authedWeb.ts: a plain
    // storageState cookie authenticates page.request but not the SPA itself).
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
      await app.waitForChatReady();
      await app.sidebarTab('Агенты').click();
      for (let i = 0; i < 10; i += 1) {
        const row = agentRow(page, new RegExp(`^${escapeRegExp(NAME_PREFIX)}`)).first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await deleteAgent(page, name);
        await agentRow(page, name).first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      }
    } catch {
      /* best-effort — never fail the run over stray test data */
    }
  });

  test('создание: имя, системный промпт, дешёвая модель Air, температура по умолчанию', async ({ page }) => {
    test.setTimeout(90_000);
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();

    await newAgentButton(page).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 15_000 });
    await agentNameInput(page).fill(agentName);
    await agentSystemPromptInput(page).fill(SYSTEM_PROMPT);
    // Provider "Maracuya" → model "Maracuya Air": the cheapest model available
    // on the platform, literally contains "Air" in its name.
    await agentProviderTrigger(page).click();
    await agentPopoverOption(page, 'Maracuya').first().click();
    await agentModelTrigger(page).click();
    await agentPopoverOption(page, /Air/i).first().click();
    // Temperature is intentionally left untouched — the form default (0.5) stays.

    await agentSaveButton(page).click();
    await expect(agentSaveSuccessToast(page), 'a success toast must appear after "Сохранить"').toBeVisible({
      timeout: 15_000,
    });

    // "Сохранить" does NOT close the dialog by itself (CreateAgent.handleSubmit
    // skips onClose outside the startChat branch) — close it explicitly.
    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 10_000 });

    await expect(agentRow(page, agentName), 'the created agent must appear as a row in the "Агенты" tab').toBeVisible({
      timeout: 15_000,
    });
  });

  test('редактирование: изменение системного промпта сохраняется', async ({ page }) => {
    test.setTimeout(90_000);
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, agentName)).toBeVisible({ timeout: 15_000 });

    // A single click on a private agent's row opens EDIT (CreateAgent with the
    // bot), not the info popup — see AgentsPanel docstring in the ported source.
    await agentRow(page, agentName).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 10_000 });

    // The name is populated from the prop immediately, but the system prompt is
    // hydrated by a separate async request (getBot) AFTER the dialog mounts
    // (CreateAgent.tsx initializes systemPrompt to "" and fills it only in that
    // request's `.then()`). Typing before it resolves gets silently clobbered by
    // the async setSystemPrompt — wait for hydration (old value) before overwriting.
    await expect(agentNameInput(page)).toHaveValue(agentName, { timeout: 10_000 });
    await expect(agentSystemPromptInput(page)).toHaveValue(SYSTEM_PROMPT, { timeout: 15_000 });
    const updatedPrompt = `${SYSTEM_PROMPT} (updated by QA)`;
    await agentSystemPromptInput(page).fill(updatedPrompt);

    await agentSaveButton(page).click();
    await expect(agentUpdateSuccessToast(page), 'a success toast must appear after saving an edit').toBeVisible({
      timeout: 15_000,
    });
    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 10_000 });

    // Reopen — the edit must actually be persisted on the backend.
    await agentRow(page, agentName).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 10_000 });
    await expect(agentSystemPromptInput(page)).toHaveValue(updatedPrompt, { timeout: 15_000 });
    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 10_000 });
  });

  test('удаление: исчезает из списка "Агенты" и из переключателя агента чата', async ({ page }) => {
    test.setTimeout(90_000);
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, agentName)).toBeVisible({ timeout: 15_000 });

    await deleteAgent(page, agentName);
    await expect(agentRow(page, agentName), 'the agent must disappear from the "Агенты" tab after deletion').toHaveCount(
      0,
      { timeout: 15_000 },
    );

    // The same list backs the chat header's agent switcher (ChatAgentSwitcher) —
    // check the deleted agent does not surface there either.
    await app.openAgentSwitcher();
    await expect(
      switcherOption(app.switcherDialog(), agentName),
      'a deleted agent must not remain an option in the "Change chat agent" dialog',
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  /**
   * Агент без имени сохраняться не должен. Заказано тестировщиком 2026-08-03.
   *
   * Проверяется НЕ конкретный способ запрета, а его результат: интерфейс может
   * держать кнопку неактивной, показывать ошибку у поля или отбивать сохранение
   * на сервере — любой из этих вариантов допустим. Недопустим ровно один исход:
   * безымянный агент появился. Поэтому тест смотрит на тост успеха, на то, что
   * диалог не закрылся, и на список агентов — так проверка выживет смену
   * реализации валидации.
   */
  test('пустое имя агента: сохранить нельзя, безымянный агент не создаётся', async ({ page }) => {
    test.setTimeout(90_000);
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    const rowsBefore = await agentsPanel(page).locator('.mc-srow').count();

    await newAgentButton(page).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 15_000 });
    // Имя оставляем пустым намеренно; всё остальное заполняем как в обычном
    // создании, чтобы единственной причиной отказа было именно имя.
    await agentNameInput(page).fill('');
    await agentSystemPromptInput(page).fill(SYSTEM_PROMPT);
    await agentProviderTrigger(page).click();
    await agentPopoverOption(page, 'Maracuya').first().click();
    await agentModelTrigger(page).click();
    await agentPopoverOption(page, /Air/i).first().click();

    const save = agentSaveButton(page);
    const blockedUpfront = await save.isDisabled();
    if (!blockedUpfront) {
      await save.click();
      await page.waitForTimeout(2000);
    }

    await expect(
      agentSaveSuccessToast(page),
      `сохранение агента с пустым именем не должно давать успех (кнопка была ${
        blockedUpfront ? 'неактивна' : 'активна и нажата'
      })`,
    ).toHaveCount(0);
    await expect(agentDialog(page), 'диалог не должен закрываться, пока имя не заполнено').toBeVisible();

    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 10_000 });
    await expect(
      agentsPanel(page).locator('.mc-srow'),
      'в списке агентов не должно появиться новой строки после отказа сохранить безымянного агента',
    ).toHaveCount(rowsBefore, { timeout: 10_000 });
  });
});

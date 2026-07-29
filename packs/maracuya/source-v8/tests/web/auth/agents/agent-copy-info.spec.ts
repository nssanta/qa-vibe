/**
 * Web · agents · "Копировать" (duplicate) and the read-only "Информация" popup.
 *
 * Two independent scenarios against the live agent catalog:
 *
 *  - "Копировать" on a private agent's row menu creates a REAL server-side
 *    duplicate named "<original> (copy)" (BotItem.tsx duplicateBot → cloneBot:
 *    GET /bots/get/:id, then POST /bots/create with the copied settings — a
 *    personal API key, if any, is dropped to key_mode "platform"). Toasts:
 *    success "Агент скопирован", failure "Не удалось скопировать агента".
 *
 *  - "Информация" on an agent's row menu opens the read-only InfoBot popup
 *    (rendered through a portal marked data-bot-modal-portal="true"), which
 *    loads its description via GET /bots/description/:id. It runs against an
 *    agent this file CREATES, so it never depends on the stand happening to have
 *    a public agent: BotModal hides the item only for the model switcher's
 *    compact menu (BotItem.tsx:351), and in the Agents sidebar every agent —
 *    private ones included — offers it and opens the very same popup
 *    (BotItem.tsx:297-300). Only the ROW CLICK differs for a private agent (it
 *    opens the edit form instead), which is why this goes through the menu.
 *
 * Row-menu/dialog selectors are not in WebApp yet — declared here per the
 * established porting guide instead of touching src/selectors/web.ts (same
 * approach as the other specs in this directory: agent-crud, agent-pin-search,
 * agent-chat).
 */
import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { apiGet } from '../../../../src/inPageApi';
import { urls } from '../../../../src/config';

const NAME_PREFIX = 'e2e-agent-copyinfo-';

/** One row of GET /bots/list — only the fields this spec reads. */
interface CatalogBot {
  id: string;
  name?: string;
  visibility?: string;
}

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

function agentCopySuccessToast(page: Page): Locator {
  return page.getByText('Агент скопирован');
}

/** The agent info popup — rendered through a portal (see agent-pin-search.spec.ts). */
function agentInfoPopup(page: Page): Locator {
  return page.locator('[data-bot-modal-portal="true"]');
}

function agentMenuItem(page: Page, label: 'Информация' | 'Копировать' | 'Удалить'): Locator {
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
 * Create a private agent through the real form — the same path agent-crud.spec.ts
 * uses. Shared by both tests here so the arrangement steps exist once.
 * Leaves the dialog closed and the agent listed.
 */
async function createPrivateAgent(page: Page, name: string): Promise<void> {
  await newAgentButton(page).click();
  await expect(agentDialog(page), 'диалог создания агента должен открыться').toBeVisible({ timeout: 15_000 });
  await agentNameInput(page).fill(name);
  await agentProviderTrigger(page).click();
  await agentPopoverOption(page, 'Maracuya').first().click();
  await agentModelTrigger(page).click();
  await agentPopoverOption(page, /Air/i).first().click();
  await agentSaveButton(page).click();
  await expect(agentSaveSuccessToast(page), 'после «Сохранить» должен появиться тост об успехе').toBeVisible({
    timeout: 15_000,
  });
  await agentCloseDialogButton(page).click();
  await expect(agentDialog(page), 'диалог создания должен закрыться после «Закрыть»').toBeHidden({ timeout: 10_000 });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** GET /bots/list — the same catalog endpoint already used by tests/tiers (gating.spec.ts, free-demo.spec.ts). */
async function listBots(page: Page): Promise<CatalogBot[]> {
  const res = await apiGet<{ bots?: CatalogBot[] }>(page, `${urls.api}/bots/list?page=1&limit=100`);
  expect(res.ok, `GET /bots/list должен вернуть успех, получили статус ${res.status}`).toBe(true);
  return res.json?.bots ?? [];
}

/** The InfoBot popup's own description fetch, triggered when it opens — see file docstring. */
function waitForDescriptionResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'GET' && /\/bots\/description\/[^/?]+/.test(new URL(res.url()).pathname),
    { timeout: 15_000 },
  );
}

test.describe('web · агенты · копирование и информация', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    // Safety net beyond the per-test `finally` below: reuses the worker's
    // already-logged-in shared page (a fresh context with an injected
    // storageState cookie would boot the SPA as a guest — see authedWeb.ts) to
    // sweep this file's agent(s) plus any stray leftovers from a crashed run,
    // all matched by name prefix only.
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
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

  test('копирование агента создаёт дубликат с суффиксом (copy)', async ({ page }) => {
    test.setTimeout(120_000);
    const app = new WebApp(page);
    const agentName = `${NAME_PREFIX}${Date.now()}`;
    const copyName = `${agentName} (copy)`;

    await app.sidebarTab('Агенты').click();

    // Arrange: a fresh private agent — same creation path as agent-crud.spec.ts.
    // Kept OUTSIDE the try/finally below: if creation itself fails, there is
    // nothing yet on the backend to clean up.
    await newAgentButton(page).click();
    await expect(agentDialog(page), 'диалог создания агента должен открыться').toBeVisible({ timeout: 15_000 });
    await agentNameInput(page).fill(agentName);
    await agentProviderTrigger(page).click();
    await agentPopoverOption(page, 'Maracuya').first().click();
    await agentModelTrigger(page).click();
    await agentPopoverOption(page, /Air/i).first().click();
    await agentSaveButton(page).click();
    await expect(agentSaveSuccessToast(page), 'после «Сохранить» должен появиться тост об успехе').toBeVisible({
      timeout: 15_000,
    });
    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page), 'диалог создания должен закрыться после «Закрыть»').toBeHidden({
      timeout: 10_000,
    });
    await expect(agentRow(page, agentName), 'созданный агент должен появиться в списке "Агенты"').toBeVisible({
      timeout: 15_000,
    });

    try {
      // Act: copy it via the row menu.
      await openAgentRowMenu(page, agentName);
      await agentMenuItem(page, 'Копировать').click();

      // Assert: success toast + a new row with the " (copy)" suffix — the
      // RESULT of the copy, not merely that the click landed.
      await expect(
        agentCopySuccessToast(page),
        'после «Копировать» должен появиться тост «Агент скопирован»',
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        agentRow(page, copyName),
        'в списке "Агенты" должна появиться копия с суффиксом " (copy)" в имени',
      ).toBeVisible({ timeout: 15_000 });

      // Assert: the copy is a REAL backend bot, not just an optimistic UI row —
      // poll the same list endpoint tests/tiers already uses until it shows up.
      await expect(async () => {
        const bots = await listBots(page);
        expect(
          bots.some((b) => b.name === copyName),
          'копия агента должна существовать на бэкенде (GET /bots/list), а не только отрисоваться оптимистично в UI',
        ).toBe(true);
      }, 'копия агента должна подтвердиться через API в разумное время').toPass({ timeout: 15_000 });
    } finally {
      // Best-effort cleanup: the copy is deleted FIRST and by its full (unique)
      // suffixed text — deleting by `agentName` first would also match the copy
      // row, since its name literally contains `agentName` as a substring.
      await deleteAgent(page, copyName).catch(() => {});
      await deleteAgent(page, agentName).catch(() => {});
    }
  });

  test('информация об агенте открывается и показывает описание', async ({ page }) => {
    test.setTimeout(120_000);

    // Uses an agent this test CREATES, not a pre-existing public one.
    //
    // The first version of this test looked up a public/system agent through the
    // API and skipped when prod had none (which is the normal state — see
    // suite-manifest.json `public-agent-catalog`). A permanent skip is a hole in
    // coverage, not a result, so it was replaced: the info popup is NOT limited
    // to public agents. BotModal hides the «Информация» item only when
    // `hideInfo` is set, and the only caller that sets it is the compact menu of
    // the model switcher (BotItem.tsx:351 — `menuVariant === "compact"`). In the
    // Agents sidebar every agent, private ones included, shows the item, and it
    // runs `setInfoBot(bot)` → renders InfoBot exactly the same way
    // (BotItem.tsx:297-300).
    //
    // What differs for a private agent is only the ROW CLICK (it opens the edit
    // form instead of the info popup, as agent-crud.spec.ts documents) — so this
    // test deliberately goes through the row menu, never the row itself.
    const app = new WebApp(page);
    const agentName = `${NAME_PREFIX}info-${Date.now()}`;

    // Agents tab FIRST: «Новый агент» only exists there, so creating before
    // switching times out on a button that is not on screen yet.
    await app.sidebarTab('Агенты').click();

    try {
      await createPrivateAgent(page, agentName);

      await expect(
        agentRow(page, agentName),
        `созданный агент "${agentName}" должен быть виден в списке "Агенты"`,
      ).toBeVisible({ timeout: 15_000 });

      // Register the response listener before triggering the click that fires it.
      const descriptionResponsePromise = waitForDescriptionResponse(page);
      await openAgentRowMenu(page, agentName);
      await agentMenuItem(page, 'Информация').click();

      const popup = agentInfoPopup(page);
      await expect(popup, 'пункт меню «Информация» должен открыть инфо-попап агента').toBeVisible({ timeout: 10_000 });
      await expect(popup, 'инфо-попап должен показывать имя агента').toContainText(agentName, {
        timeout: 10_000,
      });

      // Assert on the network outcome, not on the description block's own text: a
      // description can legitimately be empty by data, so asserting "the block is
      // non-empty" would be a false failure unrelated to any real defect. A
      // successful GET /bots/description/:id is the meaningful, data-agnostic signal.
      const descriptionResponse = await descriptionResponsePromise;
      expect(
        descriptionResponse.ok(),
        `запрос GET /bots/description/:id должен вернуть успех, получили статус ${descriptionResponse.status()}`,
      ).toBe(true);

      // Closed with Escape, not with a named button: InfoBot's close control is a
      // bare icon (ClosehIcon) with no accessible name, while the component wires
      // up useEscapeClose(onClose) — so Escape is the supported, nameable action.
      await page.keyboard.press('Escape');
      await expect(popup, 'инфо-попап должен закрываться по Escape').toBeHidden({ timeout: 10_000 });
    } finally {
      await deleteAgent(page, agentName).catch(() => {});
    }
  });
});

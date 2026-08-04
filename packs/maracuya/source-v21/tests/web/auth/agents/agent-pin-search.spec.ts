import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

// Agents-tab + create dialog + row-menu selectors are not in WebApp yet —
// declared here per the porting guide instead of touching src/selectors/web.ts.
// Verified against maracuya_web via the ported source (qa-service AgentsPanel.ts).
const NAME_PREFIX = 'e2e-agent-pinsearch-';
// Common prefix substring across this whole agents cluster (chat/crud/pinsearch
// specs) — used to tell "our own test agents" apart from real foreign ones.
const CLUSTER_PREFIX = 'e2e-agent-';

function agentsPanel(page: Page): Locator {
  return page.locator('[data-sidebar-panel="agents"]');
}

function agentRows(page: Page): Locator {
  return agentsPanel(page).locator('.mc-srow');
}

function agentRow(page: Page, name: string | RegExp): Locator {
  return agentRows(page).filter({ hasText: name });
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

function agentMenuItem(page: Page, label: 'Закрепить' | 'Открепить' | 'Удалить'): Locator {
  return page.locator('.mc-menu-item', { hasText: label });
}

function agentDeleteConfirmButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Удалить' }).last();
}

/** The agent info popup (data-bot-modal-portal is set unconditionally on it, unlike the row-menu popup). */
function agentInfoPopup(page: Page): Locator {
  return page.locator('[data-bot-modal-portal="true"]');
}

function agentSearchInput(page: Page): Locator {
  return page.getByPlaceholder('Поиск').first();
}

/** Search toggle has no accessible name — anchored structurally like AgentsPanel/Sidebar in the ported source. */
function agentSearchToggle(page: Page): Locator {
  return agentSearchInput(page).locator('..').locator('..').getByRole('button').last();
}

async function searchAgents(page: Page, query: string): Promise<void> {
  const visible = await agentSearchInput(page)
    .isVisible()
    .catch(() => false);
  if (!visible) await agentSearchToggle(page).click();
  await agentSearchInput(page).fill(query);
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

async function toggleAgentPin(page: Page, name: string | RegExp): Promise<void> {
  await openAgentRowMenu(page, name);
  const pinItem = agentMenuItem(page, 'Закрепить');
  if (await pinItem.isVisible().catch(() => false)) {
    await pinItem.click();
  } else {
    await agentMenuItem(page, 'Открепить').click();
  }
}

/** "Открепить" only shows for an already-pinned agent — read it, then close the menu without changing state. */
async function isAgentPinned(page: Page, name: string | RegExp): Promise<boolean> {
  await openAgentRowMenu(page, name);
  const pinned = await agentMenuItem(page, 'Открепить')
    .isVisible()
    .catch(() => false);
  await page.keyboard.press('Escape');
  return pinned;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Names of agent rows, top to bottom — same technique as
 * ChatList.visibleRowNames (src/selectors/chats.ts) / FoldersPanel.visibleRowNames
 * (src/selectors/folders.ts): DOM order in this sidebar list IS the order a
 * human sees, so reading `.mc-srow-title` texts in document order is the only
 * verified way to assert on POSITION rather than mere presence.
 */
async function visibleAgentRowNames(page: Page): Promise<string[]> {
  const titles = agentsPanel(page).locator('.mc-srow:visible .mc-srow-title');
  return (await titles.allInnerTexts()).map((t) => t.trim());
}

// One shared private agent for every test in this file (saves time: pin,
// search and the edit popup all exercise the same agent), created once and
// deleted once at the end.
let sharedAgentName = '';

test.describe('web · агенты · закрепление / поиск / попапы', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test.beforeAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = authed.page;
    if (!page) return; // beforeEach will skip every test via requireUserAuth() anyway
    sharedAgentName = `${NAME_PREFIX}${Date.now()}`;
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.sidebarTab('Агенты').click();
    await newAgentButton(page).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 15_000 });
    await agentNameInput(page).fill(sharedAgentName);
    await agentProviderTrigger(page).click();
    await agentPopoverOption(page, 'Maracuya').first().click();
    await agentModelTrigger(page).click();
    await agentPopoverOption(page, /Air/i).first().click();
    await agentSaveButton(page).click();
    await expect(agentSaveSuccessToast(page)).toBeVisible({ timeout: 15_000 });
    await agentCloseDialogButton(page).click();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    // Safety net: reuses the worker's already-logged-in shared page (a fresh
    // context with an injected storageState cookie would boot the SPA as a
    // guest — see authedWeb.ts) to sweep this file's shared agent plus any
    // stray leftovers from a crashed run.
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

  test('закрепление и открепление агента', async ({ page }) => {
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, sharedAgentName)).toBeVisible({ timeout: 15_000 });

    expect(await isAgentPinned(page, sharedAgentName), 'a freshly created agent must not be pinned').toBe(false);

    await toggleAgentPin(page, sharedAgentName);
    await expect(async () => {
      expect(await isAgentPinned(page, sharedAgentName)).toBe(true);
    }).toPass({ timeout: 10_000 });

    // Restore the original state — don't affect the other tests in this file.
    await toggleAgentPin(page, sharedAgentName);
    await expect(async () => {
      expect(await isAgentPinned(page, sharedAgentName)).toBe(false);
    }).toPass({ timeout: 10_000 });
  });

  test('поиск агента по имени', async ({ page }) => {
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, sharedAgentName)).toBeVisible({ timeout: 15_000 });

    await searchAgents(page, sharedAgentName.slice(0, 18));
    await expect(agentRow(page, sharedAgentName)).toBeVisible({ timeout: 10_000 });

    // The deterministic zero-result loading bug is documented in the suite
    // manifest. This acceptance test proves the shipped positive search flow.
  });

  test('попап редактирования приватного агента открывается', async ({ page }) => {
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, sharedAgentName)).toBeVisible({ timeout: 15_000 });

    await agentRow(page, sharedAgentName).click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 10_000 });
    await expect(agentNameInput(page)).toHaveValue(sharedAgentName, { timeout: 10_000 });
    await agentCloseDialogButton(page).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 10_000 });
  });

  /**
   * Порядок списка (botStore.ts, сортировка ~строки 17-74, проверено 2026-08-04,
   * origin/main maracuya_web): список отдаёт СНАЧАЛА системные модели
   * (`visibility === "model"`), ПОТОМ закреплённые пользовательские агенты,
   * потом остальные по имени. То есть «закреплённый агент выше незакреплённого»
   * верно только СРЕДИ ПОЛЬЗОВАТЕЛЬСКИХ агентов — если сравнивать позицию в
   * АБСОЛЮТНОМ списке (индекс 0 всей панели), тест был бы ЛОЖНО КРАСНЫМ на любом
   * стенде, где в каталоге есть хоть одна системная модель (а она есть всегда).
   * Поэтому ниже сравнение идёт по списку, отфильтрованному по NAME_PREFIX
   * этого файла — только двумя СВОИМИ агентами, которые тест сам создаёт и
   * закрепляет, а не по всей панели.
   *
   * Не переиспользует sharedAgentName как единственного участника сравнения:
   * нужны ДВА пользовательских агента, чтобы увидеть, что закреплённый
   * переместился выше НЕзакреплённого, а не просто "куда-то". sharedAgentName
   * участвует как один из двух (более старый, из beforeAll), второй агент
   * создаётся здесь же и убирается вместе с sharedAgentName в afterAll файла
   * (оба подходят под NAME_PREFIX).
   */
  test('закреплённый агент оказывается выше незакреплённого среди своих агентов', async ({ page }) => {
    test.setTimeout(60_000);
    const app = new WebApp(page);
    const secondAgentName = `${NAME_PREFIX}order-${Date.now()}`;

    await app.sidebarTab('Агенты').click();
    await expect(agentRow(page, sharedAgentName), 'общий агент файла должен быть виден').toBeVisible({
      timeout: 15_000,
    });

    // Второй агент — специально для сравнения позиций в этом тесте.
    await newAgentButton(page).click();
    await expect(agentDialog(page), 'диалог создания агента должен открыться').toBeVisible({ timeout: 15_000 });
    await agentNameInput(page).fill(secondAgentName);
    await agentProviderTrigger(page).click();
    await agentPopoverOption(page, 'Maracuya').first().click();
    await agentModelTrigger(page).click();
    await agentPopoverOption(page, /Air/i).first().click();
    await agentSaveButton(page).click();
    await expect(agentSaveSuccessToast(page), 'после «Сохранить» должен появиться тост об успехе').toBeVisible({
      timeout: 15_000,
    });
    await agentCloseDialogButton(page).click();
    await expect(
      agentRow(page, secondAgentName),
      `созданный агент "${secondAgentName}" должен появиться в списке "Агенты"`,
    ).toBeVisible({ timeout: 15_000 });

    /** Имена ТОЛЬКО своих агентов этого теста, сверху вниз. */
    const ourOrder = async (): Promise<string[]> =>
      (await visibleAgentRowNames(page)).filter((n) => n.startsWith(NAME_PREFIX));

    let target = '';
    try {
      const initialOrder = await ourOrder();
      const posShared = initialOrder.indexOf(sharedAgentName);
      const posSecond = initialOrder.indexOf(secondAgentName);
      expect(
        posShared,
        `агент "${sharedAgentName}" должен быть среди своих агентов; видно: ${initialOrder.join(', ')}`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        posSecond,
        `агент "${secondAgentName}" должен быть среди своих агентов; видно: ${initialOrder.join(', ')}`,
      ).toBeGreaterThanOrEqual(0);

      // Закрепляем того из двух, кто сейчас НИЖЕ — тест не должен угадывать,
      // какой из двух агентов лёг наверх при создании.
      target = posShared < posSecond ? secondAgentName : sharedAgentName;

      expect(await isAgentPinned(page, target), `перед закреплением "${target}" не должен быть закреплён`).toBe(
        false,
      );

      await toggleAgentPin(page, target);
      await expect(async () => {
        expect(await isAgentPinned(page, target)).toBe(true);
      }).toPass({ timeout: 10_000 });

      await expect(async () => {
        const order = await ourOrder();
        expect(
          order[0],
          `после закрепления "${target}" должен стать первым среди своих агентов; видно: ${order.join(', ')}`,
        ).toBe(target);
      }).toPass({ timeout: 10_000 });
    } finally {
      // Открепляем обратно строго того, кого закрепили в этом тесте — чтобы не
      // повлиять на другие тесты файла (они полагаются на "чистое",
      // незакреплённое состояние sharedAgentName). Второго агента отдельно не
      // удаляем: afterAll файла сметает всё по NAME_PREFIX, secondAgentName сюда
      // подходит.
      if (target && (await isAgentPinned(page, target).catch(() => false))) {
        await toggleAgentPin(page, target).catch(() => {});
      }
    }
  });
});

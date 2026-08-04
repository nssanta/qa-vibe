/**
 * Web · agents · "Поделиться агентом" (share link).
 *
 * BotModal.tsx/BotItem.tsx (проверено 2026-08-04, origin/main maracuya_web):
 * пункт меню строки агента показывается ТОЛЬКО для `bot.visibility ===
 * "private"` (`{onShare && bot.visibility === "private" && ...}`) и скрыт в
 * компактном меню переключателя моделей (`menuVariant === "compact"` не
 * передаёт `onShare` вовсе) — значит проверять его можно только на агенте,
 * которого создаём сами, и только через строку в списке "Агенты", не через
 * переключатель.
 *
 * Обработчик (BotItem.tsx) собирает ссылку ЦЕЛИКОМ НА КЛИЕНТЕ, без похода на
 * бэкенд — `${import.meta.env.VITE_APP_DOMAIN || window.location.origin}/share-agent/${bot.id}`
 * — и копирует её в буфер (`copyToClipboard`). Тосты — из
 * `src/i18n/locales/ru/chat.json` (сверено построчно 2026-08-04):
 *   - `shareAgentLinkCopied` = "Ссылка на агента скопирована" (успех),
 *   - `shareAgentLinkFailed` = "Не удалось скопировать ссылку" (ошибка).
 *
 * Открытие ссылки — маршрут `share-agent/:id` (src/app/RouterProvider.tsx) →
 * `PublicAgentPage.tsx`: грузит агента через `GET /bots/get/:id` и показывает
 * его имя; при ошибке — `shareAgentNotFound` = "Агент не найден или больше
 * недоступен". КЛОНИРОВАНИЕ (`POST /bots/clone/:id`) на этой странице
 * происходит ТОЛЬКО по клику на кнопку "Добавить" (`handleAdd` →
 * `cloneSharedAgent`) — сама страница его не вызывает при обычной загрузке,
 * поэтому просто открыть ссылку и прочитать заголовок безопасно. Тест ниже
 * дополнительно СТАВИТ СЕТЕВОЙ СЛУШАТЕЛЬ и явно проверяет, что этот POST не
 * ушёл — клонирование на живом проде создало бы настоящего бота на аккаунте
 * (а для не-подходящих тарифов бэкенд вместо этого отдаёт 403 PRO_REQUIRED),
 * и то и другое засоряло бы прод-аккаунт мимо цели теста.
 *
 * Row-menu/dialog selectors are not in WebApp yet — declared here per the
 * established porting guide (same approach as agent-pin-search/agent-crud/
 * agent-copy-info in this directory), copied from agent-pin-search.spec.ts.
 */
import type { Locator, Page, Request } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { apiGet } from '../../../../src/inPageApi';
import { urls } from '../../../../src/config';

const NAME_PREFIX = 'e2e-agent-share-';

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

/** Точные строки из src/i18n/locales/ru/chat.json (сверено 2026-08-04). */
function agentShareSuccessToast(page: Page): Locator {
  return page.getByText('Ссылка на агента скопирована', { exact: true });
}

function agentShareFailToast(page: Page): Locator {
  return page.getByText('Не удалось скопировать ссылку', { exact: true });
}

function shareAgentNotFoundText(page: Page): Locator {
  return page.getByText('Агент не найден или больше недоступен', { exact: true });
}

function agentMenuItem(page: Page, label: 'Поделиться агентом' | 'Удалить'): Locator {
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
 * Create a private agent through the real form — same path as agent-crud.spec.ts
 * / agent-copy-info.spec.ts. Leaves the dialog closed and the agent listed.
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

/** GET /bots/list — тот же каталожный эндпоинт, что и в agent-copy-info.spec.ts. */
async function listBots(page: Page): Promise<CatalogBot[]> {
  const res = await apiGet<{ bots?: CatalogBot[] }>(page, `${urls.api}/bots/list?page=1&limit=100`);
  expect(res.ok, `GET /bots/list должен вернуть успех, получили статус ${res.status}`).toBe(true);
  return res.json?.bots ?? [];
}

/** Совпадает ли запрос с клонированием шаренного агента — POST /bots/clone/:id. */
function isCloneRequest(req: Request): boolean {
  return req.method() === 'POST' && /\/bots\/clone\/[^/?]+/.test(new URL(req.url()).pathname);
}

test.describe('web · агенты · поделиться агентом', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    // Safety net: reuses the worker's already-logged-in shared page (a fresh
    // context with an injected storageState cookie would boot the SPA as a
    // guest — see authedWeb.ts) to sweep this file's agent(s) plus any stray
    // leftovers from a crashed run, all matched by name prefix only.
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

  test('«Поделиться агентом» кладёт ссылку в буфер и не даёт тост об ошибке', async ({ page }) => {
    test.setTimeout(90_000);
    // Клиентское копирование в буфер требует явного разрешения контекста —
    // тот же приём, что в chat-copy.spec.ts (эталон для буфера обмена).
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: urls.web });

    const app = new WebApp(page);
    const agentName = `${NAME_PREFIX}${Date.now()}`;

    await app.sidebarTab('Агенты').click();
    await createPrivateAgent(page, agentName);
    await expect(agentRow(page, agentName), `созданный агент "${agentName}" должен быть виден в списке "Агенты"`).toBeVisible(
      { timeout: 15_000 },
    );

    try {
      const bots = await listBots(page);
      const bot = bots.find((b) => b.name === agentName);
      expect(bot?.id, `созданный агент "${agentName}" должен быть виден в GET /bots/list с id`).toBeTruthy();
      const agentId = bot!.id;

      await openAgentRowMenu(page, agentName);
      await agentMenuItem(page, 'Поделиться агентом').click();

      await expect(
        agentShareSuccessToast(page),
        'после «Поделиться агентом» должен появиться тост «Ссылка на агента скопирована»',
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        agentShareFailToast(page),
        'тост об ошибке копирования не должен появляться на успешном пути',
      ).toHaveCount(0);

      // Тост выше — собственное подтверждение продукта, что копирование
      // произошло. Чтение буфера обратно — доп. проверка, ненадёжная в
      // headless Chromium (readText() может вернуть пустую строку даже после
      // успешного copy — см. chat-copy.spec.ts, тот же приём и та же
      // формулировка): пустое чтение считаем ограничением окружения, а не
      // дефектом продукта, и доверяем тосту.
      await page.bringToFront();
      const clipboardText = await page
        .evaluate(() => navigator.clipboard.readText().catch(() => ''))
        .catch(() => '');
      if (clipboardText.trim().length > 0) {
        // Не сверяем домен строкой в строку: продукт берёт его из
        // import.meta.env.VITE_APP_DOMAIN, если задан, иначе — из
        // window.location.origin (BotItem.tsx), а точное значение
        // VITE_APP_DOMAIN прод-сборки нам не известно (переменная нигде не
        // закоммичена — .env.production в репозитории отсутствует). Значимая
        // и стабильно проверяемая часть — путь и id агента.
        expect(
          clipboardText.trim(),
          `скопированная ссылка должна вести на .../share-agent/${agentId}, получили "${clipboardText.trim()}"`,
        ).toMatch(new RegExp(`/share-agent/${escapeRegExp(agentId)}$`));
      } else {
        // eslint-disable-next-line no-console
        console.log(
          '[agent-share] clipboard.readText() пуст (headless-ограничение) — доверяем тосту «Ссылка на агента скопирована»',
        );
      }
    } finally {
      await deleteAgent(page, agentName).catch(() => {});
    }
  });

  test('страница /share-agent/:id показывает имя агента и не клонирует его', async ({ page }) => {
    test.setTimeout(90_000);

    const app = new WebApp(page);
    const agentName = `${NAME_PREFIX}open-${Date.now()}`;

    await app.sidebarTab('Агенты').click();
    await createPrivateAgent(page, agentName);
    await expect(agentRow(page, agentName), `созданный агент "${agentName}" должен быть виден в списке "Агенты"`).toBeVisible(
      { timeout: 15_000 },
    );

    const bots = await listBots(page);
    const bot = bots.find((b) => b.name === agentName);
    expect(bot?.id, `созданный агент "${agentName}" должен быть виден в GET /bots/list с id`).toBeTruthy();
    const agentId = bot!.id;

    // Слушатель ставим ДО навигации и снимаем в finally: PublicAgentPage при
    // обычной загрузке (без клика на "Добавить") не должен слать
    // POST /bots/clone/:id — только GET /bots/get/:id для отображения имени
    // (см. docstring файла). Ловим это по сети, а не полагаемся на "кнопку
    // не нажимали": так находка была бы видна, даже если продукт когда-нибудь
    // начнёт клонировать агента автоматически при заходе по ссылке.
    const cloneRequests: string[] = [];
    const onRequest = (req: Request): void => {
      if (isCloneRequest(req)) cloneRequests.push(req.url());
    };
    page.on('request', onRequest);

    try {
      await app.robustGoto(`/share-agent/${agentId}`);

      await expect(
        page.getByRole('heading', { name: agentName }),
        `страница /share-agent/:id должна показывать имя агента "${agentName}"`,
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        shareAgentNotFoundText(page),
        'страница не должна показывать «Агент не найден или больше недоступен» для существующего агента',
      ).toHaveCount(0);

      expect(
        cloneRequests,
        'простое открытие /share-agent/:id НЕ должно клонировать агента (POST /bots/clone/:id) — ' +
          'клонирование в продукте запускается только явным кликом на кнопку "Добавить", а автоклон ' +
          'засорял бы прод-аккаунт лишними ботами (или упирался бы в 403 PRO_REQUIRED для чужих тарифов)',
      ).toEqual([]);
    } finally {
      page.off('request', onRequest);
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      await deleteAgent(page, agentName).catch(() => {});
    }
  });
});

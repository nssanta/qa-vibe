import type { Locator, Page, Request, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Отправка сообщения с клавиатуры. Заказано тестировщиком 2026-08-04:
 * «Проверка Отправка сообщения — Enter / ⌘ + Enter (Mac) · Shift + Enter (Windows)».
 *
 * Что на самом деле делает продукт (InputBlock.tsx, обработчик keydown у
 * textarea, проверено по прод-ветке origin/main 2026-08-04):
 *   - режим `enter` (по умолчанию): Enter отправляет, если не зажаты Shift, Ctrl
 *     и Cmd; то есть Shift+Enter — перенос строки;
 *   - режим `mod-enter`: отправляет ЛЮБАЯ из комбинаций Ctrl+Enter, Cmd+Enter,
 *     Shift+Enter, а обычный Enter даёт перенос строки.
 * Режим живёт в localStorage["personalization"].sendMode и переключается в
 * настройках: «Персонализация» → блок «Отправка сообщения» (только десктоп).
 *
 * ⚠ Mac и Windows в коде НЕ различаются: обработчик смотрит на `ctrlKey ||
 * metaKey` одинаково, а разница есть только в подписи варианта в настройках
 * («⌘ + Enter (Mac) · Shift + Enter (Windows)» — это один и тот же режим).
 * Поэтому тесты жмут только Shift+Enter и Control+Enter и НИКОГДА не Meta:
 * Control+Enter валиден на обеих системах, а Meta+Enter на Windows-машине
 * тестировщика проверял бы клавишу, которой у него нет.
 *
 * ⚠ Режим отправки — глобальная настройка браузера, а страница в наборе одна на
 * воркер (fixtures/authedWeb.ts). Утёкший `mod-enter` сломал бы любой соседний
 * тест, который отправляет сообщение, поэтому afterEach возвращает `enter`.
 * `clearPersistedChatState` ключ "personalization" не чистит — на него тут
 * рассчитывать нельзя.
 */

const ASK_PATH_RE = /\/llm\/user\/chat\/ask(?:[/?]|$)/;
const STOP_PATH_RE = /\/llm\/user\/chat\/[^/]+\/stop(?:[/?]|$)/;

function isAskRequest(req: Request): boolean {
  return req.method() === 'POST' && ASK_PATH_RE.test(new URL(req.url()).pathname);
}

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && ASK_PATH_RE.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function waitForStopResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && STOP_PATH_RE.test(new URL(res.url()).pathname),
    { timeout: 20_000 },
  );
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function sendState(page: Page): Locator {
  return page.locator('[data-state="send"]');
}

/** Длинный запрос: нужен, чтобы генерацию было чем оборвать сразу после старта. */
const LONG_PROMPT =
  'Напиши подробное сочинение минимум на 10 абзацев про историю чая в Китае. Не сокращай и не резюмируй.';

type SendMode = 'enter' | 'mod-enter';

/**
 * Кнопка варианта в блоке «Отправка сообщения».
 *
 * Подпись второго варианта содержит символ ⌘, который на Windows-консоли
 * тестировщика читается плохо, а в исходнике локали записан как есть
 * (settings.json → appearance.sendMode.modEnter). Поэтому матчим по устойчивому
 * хвосту «Shift + Enter (Windows)», а не по всей строке: сам символ в локаторе
 * не участвует, и правка подписи с сохранением смысла тест не сломает.
 */
function sendModeOption(page: Page, mode: SendMode): Locator {
  const pattern = mode === 'enter' ? /^Enter$/ : /Shift \+ Enter \(Windows\)/;
  return page.getByRole('button', { name: pattern }).first();
}

/** Текущий режим отправки — из того же места, где его держит продукт. */
async function readSendMode(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    try {
      const raw = localStorage.getItem('personalization');
      return raw ? ((JSON.parse(raw)?.state?.sendMode as string | undefined) ?? null) : null;
    } catch {
      return null;
    }
  });
}

/** Переключить режим отправки через настройки и дождаться, что он сохранился. */
async function setSendMode(page: Page, mode: SendMode): Promise<void> {
  const app = new WebApp(page);
  await app.robustGoto('/settings?section=appearance');
  await app.acceptCookies();
  const appearanceTab = page.getByRole('button', { name: /^(Персонализация|Personalization)$/ }).first();
  await expect(appearanceTab, 'в настройках должен быть раздел «Персонализация»').toBeVisible({ timeout: 20_000 });
  await appearanceTab.click();

  const option = sendModeOption(page, mode);
  await expect(
    option,
    'блок «Отправка сообщения» должен быть виден — он рендерится только на десктопном размере окна',
  ).toBeVisible({ timeout: 20_000 });
  await option.click();
  await expect
    .poll(() => readSendMode(page), {
      message: `режим отправки должен сохраниться как ${mode}`,
      timeout: 10_000,
    })
    .toBe(mode);
}

/** Вернуться в чат и открыть новый — общий вход для всех тестов файла. */
async function openFreshChat(page: Page): Promise<WebApp> {
  const app = new WebApp(page);
  await app.gotoChat();
  await app.waitForChatReady();
  await app.startNewChat();
  return app;
}

test.describe('web · действия в чате · отправка сообщения с клавиатуры', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    await openFreshChat(page);
  });

  test.afterEach(async ({ page }) => {
    // Настройка глобальная и живёт в localStorage — возвращаем дефолт, иначе
    // следующий тест прогона будет отправлять сообщения не той клавишей.
    if ((await readSendMode(page).catch(() => null)) !== 'enter') {
      await setSendMode(page, 'enter').catch(() => {});
    }
  });

  test('Shift+Enter переносит строку и не отправляет сообщение', async ({ page }) => {
    test.setTimeout(120_000);

    await setSendMode(page, 'enter');
    const app = await openFreshChat(page);

    const askRequests: Request[] = [];
    const capture = (req: Request): void => {
      if (isAskRequest(req)) askRequests.push(req);
    };
    page.on('request', capture);

    try {
      const composer = app.composer();
      await composer.click();
      // pressSequentially, а не fill: нужен реальный поток keydown, потому что
      // проверяется именно обработчик клавиатуры, а не значение поля.
      await composer.pressSequentially('первая строка');
      await composer.press('Shift+Enter');
      await composer.pressSequentially('вторая строка');

      const value = await composer.inputValue();
      expect(value, 'Shift+Enter должен добавить перевод строки в поле ввода').toContain('\n');
      expect(value, 'обе набранные строки должны остаться в поле ввода').toContain('первая строка');
      expect(value, 'обе набранные строки должны остаться в поле ввода').toContain('вторая строка');

      // Даём фронту время на случайную отправку: без паузы «запросов нет»
      // проходило бы и тогда, когда запрос ещё не успел уйти.
      await page.waitForTimeout(1500);
      expect(
        askRequests.length,
        `Shift+Enter не должен отправлять сообщение, а ушло запросов генерации: ${askRequests.length}`,
      ).toBe(0);
      await expect(
        sendState(page),
        'композер должен остаться в состоянии send — генерация не начиналась',
      ).toBeVisible();
    } finally {
      page.off('request', capture);
      await app.composer().fill('');
    }
  });

  test('в режиме "Cmd/Shift+Enter" обычный Enter не отправляет сообщение', async ({ page }) => {
    test.setTimeout(120_000);

    await setSendMode(page, 'mod-enter');
    const app = await openFreshChat(page);

    const askRequests: Request[] = [];
    const capture = (req: Request): void => {
      if (isAskRequest(req)) askRequests.push(req);
    };
    page.on('request', capture);

    try {
      const composer = app.composer();
      await composer.click();
      await composer.pressSequentially('строка до переноса');
      // В этом режиме отправляют Ctrl/Cmd+Enter И Shift+Enter, а перенос строки
      // даёт как раз обычный Enter — поэтому здесь жмём именно его.
      await composer.press('Enter');
      await composer.pressSequentially('строка после переноса');

      const value = await composer.inputValue();
      expect(value, 'в режиме mod-enter обычный Enter должен переносить строку').toContain('\n');
      expect(value, 'текст должен остаться в поле ввода, а не уехать в чат').toContain('строка после переноса');

      await page.waitForTimeout(1500);
      expect(
        askRequests.length,
        `в режиме mod-enter обычный Enter не должен отправлять сообщение, а ушло запросов: ${askRequests.length}`,
      ).toBe(0);
    } finally {
      page.off('request', capture);
      await app.composer().fill('');
    }
  });

  test('Enter отправляет сообщение, а в режиме Cmd/Shift+Enter отправляет Ctrl+Enter', async ({ page }) => {
    requireSpendAllowed(); // два реальных обращения к модели, оба сразу обрываются «Стоп»
    test.setTimeout(300_000);

    // ── Режим по умолчанию: отправляет Enter ────────────────────────────────
    await setSendMode(page, 'enter');
    const app = await openFreshChat(page);

    const firstAsk = waitForAskResponse(page);
    const composer = app.composer();
    await composer.click();
    await composer.fill(LONG_PROMPT);
    await composer.press('Enter');

    expect((await firstAsk).ok(), 'Enter в режиме по умолчанию должен отправить сообщение').toBeTruthy();
    await expect(
      generatingState(page),
      'после отправки по Enter композер должен перейти в [data-state="generating"]',
    ).toBeVisible({ timeout: 30_000 });
    await app.assertDailyLimitNotReached();
    await expect(composer, 'после отправки поле ввода должно очиститься').toHaveValue('');

    // Генерацию сразу обрываем: тест про клавиши, а не про ответ модели —
    // дожидаться полного ответа значило бы тратить минуты прогона впустую.
    const firstStop = waitForStopResponse(page);
    await generatingState(page).click();
    expect((await firstStop).ok(), 'запрос остановки должен вернуть успех').toBeTruthy();
    await expect(sendState(page), 'после «Стоп» композер должен вернуться в send').toBeVisible({ timeout: 60_000 });

    // ── Режим mod-enter: отправляет Ctrl+Enter ──────────────────────────────
    await setSendMode(page, 'mod-enter');
    const appAfter = await openFreshChat(page);

    const secondAsk = waitForAskResponse(page);
    const composerAfter = appAfter.composer();
    await composerAfter.click();
    await composerAfter.fill(LONG_PROMPT);
    await composerAfter.press('Control+Enter');

    expect(
      (await secondAsk).ok(),
      'Ctrl+Enter в режиме «⌘ + Enter (Mac) · Shift + Enter (Windows)» должен отправить сообщение',
    ).toBeTruthy();
    await expect(
      generatingState(page),
      'после отправки по Ctrl+Enter композер должен перейти в [data-state="generating"]',
    ).toBeVisible({ timeout: 30_000 });
    await appAfter.assertDailyLimitNotReached();

    const secondStop = waitForStopResponse(page);
    await generatingState(page).click();
    expect((await secondStop).ok(), 'запрос остановки должен вернуть успех').toBeTruthy();
    await expect(sendState(page), 'после «Стоп» композер должен вернуться в send').toBeVisible({ timeout: 60_000 });
  });
});

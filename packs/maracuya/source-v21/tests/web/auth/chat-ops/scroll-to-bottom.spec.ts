import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Прокрутка ленты чата. Заказано тестировщиком 2026-08-04, два пункта:
 *   14) «После нового сообщения чат автоматически прокручивается вниз»;
 *   15) «Когда много сообщений и ты пролистываешь наверх, появляется стрелка
 *       скролла вниз — проверить её работоспособность».
 *
 * Как это устроено в продукте (hooks/useChatAutoScroll.ts + ScrollDownBtn.tsx,
 * проверено по прод-ветке origin/main 2026-08-04):
 *   - контейнер прокрутки — `.messages-area` (chat-main.tsx передаёт его ref в
 *     useChatAutoScroll как containerRef);
 *   - «внизу» продукт считает не по максимальному scrollTop, а с допуском
 *     SCROLL_THRESHOLD = 80 px: `scrollHeight - scrollTop - clientHeight < 80`.
 *     Тесты ниже используют ровно этот критерий — сравнивать с точным
 *     максимумом нельзя, тест был бы ложно красным;
 *   - режим прокрутки по умолчанию — `fixed-stream`: начало нового ответа
 *     «прибивается» к верху вьюпорта (STREAM_TOP_OFFSET_PX = 56), поэтому
 *     буквального «доскроллено в самый низ» во время стрима продукт не обещает.
 *     Отсюда формулировка проверки пункта 14: отправленное сообщение должно быть
 *     ВИДНО во вьюпорте, а лента — уехать вниз от места, где её оставили;
 *   - кнопка возврата — `button[aria-label="Прокрутить вниз"]` (текст из
 *     ru/chat.json → scrollToBottom), рендерится, пока пользователь не внизу.
 *
 * Оба теста тратят реальную генерацию: сделать ленту прокручиваемой без ответа
 * модели нельзя — сообщения в чате появляются только через реальный /ask
 * (API-способа добавить сообщение в продукте нет).
 */

const ASK_PATH_RE = /\/llm\/user\/chat\/ask(?:[/?]|$)/;
const STOP_PATH_RE = /\/llm\/user\/chat\/[^/]+\/stop(?:[/?]|$)/;

/**
 * Запрос, который даёт много ВЫСОТЫ быстро: список по строкам, а не рассуждение.
 *
 * История двух неудачных версий (замеры на живом проде 2026-08-04):
 *   1) «числа от 1 до 150 через запятую» — ответ пришёл одной длинной строкой,
 *      после переноса занял меньше высоты, чем окно ленты;
 *   2) «каждое число на новой строке» — модель так и ответила, но одиночные
 *      переводы строк в markdown не дают перевода в вёрстке, и в ленте снова
 *      оказалась ОДНА строка «1 2 3 … 40» (scrollHeight == clientHeight).
 * Поэтому просим именно нумерованный markdown-список: он превращается в
 * настоящий <ol> с отдельными пунктами, и высота растёт предсказуемо.
 */
const LONG_LIST_PROMPT =
  'Ответь только нумерованным markdown-списком из 40 пунктов. В каждом пункте одно слово: строка. ' +
  'Без вступления и без заключения.';

/**
 * Окно ленты на время теста уменьшаем: так переполнение гарантировано и не
 * зависит от того, насколько разговорчивой окажется модель, — это дешевле, чем
 * выпрашивать у неё десять абзацев.
 *
 * ⚠ Страница в наборе одна на воркер (fixtures/authedWeb.ts), поэтому размер
 * ОБЯЗАТЕЛЬНО возвращается в `finally`: утёкшее маленькое окно ломало бы
 * соседние тесты, которые рассчитывают на обычный десктопный размер.
 */
const NARROW_VIEWPORT = { width: 1280, height: 480 };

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

function messagesArea(page: Page): Locator {
  return page.locator('.messages-area').first();
}

function scrollDownButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Прокрутить вниз' });
}

interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** Тот же критерий «внизу», что у продукта (SCROLL_THRESHOLD = 80). */
  distanceToBottom: number;
}

async function scrollMetrics(page: Page): Promise<ScrollMetrics> {
  return page.evaluate(() => {
    const el = document.querySelector('.messages-area') as HTMLElement | null;
    if (!el) return { scrollTop: -1, scrollHeight: -1, clientHeight: -1, distanceToBottom: -1 };
    return {
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: Math.round(el.scrollHeight),
      clientHeight: Math.round(el.clientHeight),
      distanceToBottom: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
    };
  });
}

/** Увести ленту в самый верх — имитация «пролистал наверх». */
async function scrollToTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('.messages-area') as HTMLElement | null;
    if (el) el.scrollTop = 0;
  });
}

/** Довести чат до состояния «в ленте есть длинный ответ и она прокручивается». */
async function fillChatWithLongReply(page: Page, app: WebApp): Promise<void> {
  // Веб-поиск выключаем: тесту нужен просто длинный ответ, а поиск добавляет к
  // запросу выдачу на десятки тысяч знаков и минуты ожидания (на этом уже
  // краснел тест системного промпта агента, см. agents/agent-chat.spec.ts).
  await app.setWebSearch(false);

  const ask = waitForAskResponse(page);
  await app.sendMessage(LONG_LIST_PROMPT);
  expect((await ask).ok(), 'запрос генерации должен пройти успешно').toBeTruthy();
  await expect(generatingState(page), 'генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
  await app.assertDailyLimitNotReached();

  // Раскладка догоняет текст не мгновенно, поэтому предпосылку проверяем
  // опросом, а не одним замером сразу после исчезновения [data-state=generating].
  await expect
    .poll(
      async () => {
        const m = await scrollMetrics(page);
        return m.scrollHeight - m.clientHeight;
      },
      {
        message:
          'лента должна стать прокручиваемой (содержимое выше окна) — иначе проверять прокрутку нечем. Если запас ' +
          'нулевой, значит ответ модели оказался коротким: подними число пунктов в LONG_LIST_PROMPT',
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0);
}

test.describe('web · действия в чате · прокрутка ленты', () => {
  /** Исходный размер окна воркера — восстанавливается после каждого теста. */
  let originalViewport: { width: number; height: number } | null = null;

  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    originalViewport = page.viewportSize();
    await page.setViewportSize(NARROW_VIEWPORT);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await app.startNewChat();
  });

  test.afterEach(async ({ page }) => {
    // Обязательно: страница общая на воркер, утёкшее узкое окно сломало бы
    // соседние тесты (см. комментарий у NARROW_VIEWPORT).
    if (originalViewport) await page.setViewportSize(originalViewport).catch(() => {});
  });

  test('после отправки нового сообщения лента прокручивается к нему', async ({ page }) => {
    requireSpendAllowed(); // нужен реальный длинный ответ, чтобы ленту было куда прокручивать
    test.setTimeout(420_000);

    const app = new WebApp(page);
    await fillChatWithLongReply(page, app);

    // Уходим наверх — иначе проверка бессмысленна: мы и так были бы внизу.
    await scrollToTop(page);
    const atTop = await scrollMetrics(page);
    expect(atTop.scrollTop, 'перед отправкой лента должна быть прокручена наверх').toBeLessThan(50);

    // Отправляем новое сообщение и смотрим, вернулась ли лента к нему.
    const secondAsk = waitForAskResponse(page);
    const marker = `метка прокрутки ${Date.now()}`;
    await app.sendMessage(`Ответь одним словом: ок. ${marker}`);
    expect((await secondAsk).ok(), 'второй запрос генерации должен пройти успешно').toBeTruthy();

    const userMessage = page.locator('[data-chat-message-id]', { hasText: marker }).last();
    await expect(
      userMessage,
      'только что отправленное сообщение должно быть видно во вьюпорте — это и есть «чат прокрутился вниз» ' +
        '(режим fixed-stream не обещает буквального максимума scrollTop, см. шапку файла)',
    ).toBeInViewport({ timeout: 30_000 });

    const afterSend = await scrollMetrics(page);
    expect(
      afterSend.scrollTop,
      `лента должна уехать вниз от места, где её оставили: было scrollTop=${atTop.scrollTop}, ` +
        `стало ${afterSend.scrollTop}`,
    ).toBeGreaterThan(atTop.scrollTop);

    // Генерацию обрываем: тест про прокрутку, а не про ответ модели.
    const stop = waitForStopResponse(page);
    await generatingState(page).click().catch(() => {});
    await stop.catch(() => null);
  });

  test('стрелка прокрутки вниз появляется при подъёме наверх и возвращает в конец ленты', async ({ page }) => {
    requireSpendAllowed(); // нужен реальный длинный ответ, чтобы появилась прокрутка
    test.setTimeout(420_000);

    const app = new WebApp(page);
    await fillChatWithLongReply(page, app);

    await scrollToTop(page);

    const button = scrollDownButton(page);
    await expect(
      button,
      'после подъёма наверх должна появиться кнопка «Прокрутить вниз» (продукт показывает её, пока до низа ' +
        'больше 80 px)',
    ).toBeVisible({ timeout: 20_000 });

    await button.click();

    // Кнопка обязана исчезнуть — она и есть индикатор «мы не внизу».
    await expect(
      button,
      'после клика по «Прокрутить вниз» кнопка должна скрыться — значит лента действительно доехала до конца',
    ).toBeHidden({ timeout: 20_000 });

    const metrics = await scrollMetrics(page);
    expect(
      metrics.distanceToBottom,
      'после клика лента должна оказаться внизу по тому же критерию, что у продукта (меньше 80 px до конца), ' +
        `а осталось ${metrics.distanceToBottom} px`,
    ).toBeLessThan(80);

    await expect(
      page.locator('[data-chat-message-id]').last(),
      'последнее сообщение ленты должно быть видно во вьюпорте',
    ).toBeInViewport({ timeout: 10_000 });
  });
});

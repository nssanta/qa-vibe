import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Формулы в ответе должны быть ОТРИСОВАНЫ, а не показаны пользователю сырым
 * LaTeX-исходником.
 *
 * Фронт рендерит математику через KaTeX (remark-math + rehype-katex, см.
 * maracuya_web package.json и App.tsx с katex.min.css), поэтому отрисованная
 * формула — это элемент `.katex` в пузыре сообщения, а провал выглядит как
 * `$$X_{им}(t+\Delta t) = ...$$` прямо в тексте.
 *
 * Найдено на живом проде 2026-07-30: в длинном техническом ответе часть формул
 * отрисовалась, а блок с `\begin{cases}` и русским текстом внутри `\text{...}`
 * уехал пользователю как есть — вместе с `$$` посреди абзаца и слитными
 * вставками вида `$0или-1$`. Такую разметку remark-math не распознаёт как
 * математику.
 *
 * Тест регрессионный и по своей природе зависит от того, ЧТО вернула модель:
 * при корректной разметке он зелёный, при сломанной — красный. Если формул в
 * ответе не оказалось вовсе, проверять нечего — тогда `[ENV]`-скип, а не
 * ложное падение.
 */

/**
 * Сырые LaTeX-маркеры в ВИДИМОМ тексте. Любой из них означает, что исходник
 * доехал до пользователя: `$$` — блочная формула, `\begin{` — окружение
 * (cases/aligned), остальное — команды, которые внутри `.katex` уже не
 * встречаются, потому что превращаются в разметку.
 */
const RAW_LATEX = /\$\$|\\begin\{|\\frac|\\cdot|\\text\{|\\Delta|\\sigma|\\varepsilon|\\geq|\\leq/g;

/**
 * Запросы, выводящие модель на формулы. Третий воспроизводит именно ту
 * комбинацию, на которой разметка поехала на проде: система случаев с русским
 * текстом в условиях ПЛЮС пояснения обозначений прямо в абзаце — тогда модель
 * ставит `$$` посреди текста, и это уже не распознаётся как математика.
 */
const FORMULA_PROMPTS = [
  'Запиши формулу ПИД-регулятора: пропорциональная, интегральная и дифференциальная составляющие. Оформи формулами.',
  'Покажи переключающую функцию с зоной нечувствительности как систему из трёх случаев ' +
    'и поясни обозначения в тексте.',
  'Подробно объясни, как связаны ПИД-закон регулирования и преобразование его выхода в сигнал ' +
    'для исполнительного механизма постоянной скорости. Приведи переключающую функцию с зоной ' +
    'нечувствительности системой случаев, формулу обновления положения клапана X_им(t+Δt) с ' +
    'ограничением диапазона 0…100%, и поясни каждое обозначение прямо внутри абзацев, ' +
    'не вынось пояснения в отдельный список.',
];

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

test.describe('web · действия в чате · отображение формул', () => {
  // Без повторов, в отличие от остального набора. Сырой LaTeX в ответе — не
  // тормоза прода, которые лечит retry, а дефект: повтор просто перекатывает
  // кости заново, пока модель случайно не ответит корректной разметкой, и в
  // отчёте это выглядит как flaky вместо находки. Проверено на проде
  // 2026-07-30: из трёх прогонов подряд два красных (остались \frac, \Delta,
  // \text{), третий зелёный.
  test.describe.configure({ retries: 0 });

  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('формулы отрисованы, а не показаны сырым LaTeX', async ({ page }) => {
    requireSpendAllowed(); // два реальных ответа модели
    test.setTimeout(420_000);

    const app = new WebApp(page);
    await app.startNewChat();
    const generating = page.locator('[data-state="generating"]');
    let renderedTotal = 0;

    for (const [index, prompt] of FORMULA_PROMPTS.entries()) {
      await app.sendMessage(prompt);
      // Ждём именно конец генерации: по ходу стрима разметка ещё не дорисована,
      // и «сырой» LaTeX в середине потока — нормальное промежуточное состояние.
      await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
      await expect(generating, `запрос ${index + 1}: генерация должна завершиться`).toHaveCount(0, {
        timeout: 300_000,
      });
      // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
      await app.assertDailyLimitNotReached();
      await page.waitForTimeout(2000);

      const reply = lastMessage(page);
      const text = (await reply.innerText()).trim();
      const rendered = await reply.locator('.katex').count();
      renderedTotal += rendered;
      const rawMarkers = [...new Set(text.match(RAW_LATEX) ?? [])];

      expect(
        rawMarkers,
        `запрос ${index + 1}: в ответе остался сырой LaTeX ${JSON.stringify(rawMarkers)} — ` +
          `пользователь видит исходник вместо формулы (отрисовано формул: ${rendered}); ` +
          `фрагмент ответа: ${text.slice(0, 400)}`,
      ).toEqual([]);
    }

    // Ноль отрисованных формул при чистом тексте — это не «рендер сломан», а
    // «модель ответила без формул»: проверять нечего, и падать не за что.
    test.skip(
      renderedTotal === 0,
      '[ENV] модель ответила без формул — отображение формул проверить не на чем',
    );
  });
});

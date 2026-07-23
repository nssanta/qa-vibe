/**
 * Чистая логика шага `eval_js` — без зависимости от Playwright `Page`.
 *
 * Три независимые части, ни одна из которых не трогает браузер:
 *   - `withTimeout`        — таймаут-обёртка для промиса `page.evaluate(...)`;
 *   - `describeEvalResult` — усечённое строковое представление результата для отчёта;
 *   - `assertEvalResult`   — проверка `expectTruthy`/`expectEquals`.
 *
 * Вынесено отдельно от `registry.ts` (по образцу `resolveVisualCheckEnv` в
 * `visualCheck.ts`), чтобы юнит-тестировать без браузера — см.
 * `src/__tests__/evalJs.test.ts`. Сам вызов `page.evaluate` остаётся в
 * `registry.ts`, т.к. ему нужна живая страница.
 */

import { isDeepStrictEqual } from "node:util";
import type { StepOfType } from "@qa/catalog";

/** Максимальная длина усечённого представления результата `eval_js` в отчёте. */
export const EVAL_RESULT_MAX_CHARS = 2000;

/**
 * Готовит результат `eval_js` для попадания в отчёт: `JSON.stringify` +
 * усечение до `maxChars`.
 *
 * БЕЗОПАСНОСТЬ: результат исполнения авторского JS в контексте страницы может
 * содержать что угодно (в т.ч. чувствительные данные страницы) — поэтому в
 * отчёт кладём только усечённый фрагмент для диагностики, а не сериализацию
 * целиком. Функция НЕ предназначена для дампа секретов — только для того,
 * чтобы автор шага видел, что вернуло его выражение.
 *
 * @param value Значение, возвращённое `page.evaluate` (либо `expectEquals` для
 *   сообщения об ошибке).
 * @param maxChars Порог усечения (по умолчанию {@link EVAL_RESULT_MAX_CHARS}).
 * @returns Строка для лога/отчёта шага.
 */
export function describeEvalResult(
  value: unknown,
  maxChars: number = EVAL_RESULT_MAX_CHARS,
): string {
  let json: string;
  try {
    // JSON.stringify(undefined) === undefined (не строка) — например, если
    // expression ничего не возвращает (void). Фолбэк на String() покрывает
    // и этот случай, и не-JSON значения (функции, symbol и т.п.).
    json = JSON.stringify(value) ?? String(value);
  } catch {
    // Круговые ссылки и подобное — JSON.stringify бросает TypeError.
    json = String(value);
  }
  if (json.length <= maxChars) return json;
  return `${json.slice(0, maxChars)}… (усечено, всего ${json.length} симв.)`;
}

/** Результат проверки `expectTruthy`/`expectEquals` шага `eval_js`. */
export interface EvalAssertionResult {
  /** `true` — обе заданные проверки (если заданы) прошли. */
  ok: boolean;
  /** Русское пояснение первой/всех провалившихся проверок (пусто при `ok`). */
  message: string;
}

/**
 * Проверяет результат `eval_js` против `expectTruthy`/`expectEquals`.
 *
 * Оба условия НЕЗАВИСИМЫ: если заданы одновременно — проверяются оба, и шаг
 * падает, если провалилось хотя бы одно (сообщение включает все провалы).
 * Если не задано ни одно — шаг action/probe: всегда `ok: true` (провал самого
 * JS-выражения обрабатывается ДО вызова этой функции, см. `registry.ts`).
 *
 * @param step Поля `expectTruthy`/`expectEquals` шага `eval_js`.
 * @param result Значение, возвращённое `page.evaluate`.
 * @returns `{ ok, message }` — `message` пуст, если `ok === true`.
 */
export function assertEvalResult(
  step: Pick<StepOfType<"eval_js">, "expectTruthy" | "expectEquals">,
  result: unknown,
): EvalAssertionResult {
  const failures: string[] = [];

  if (step.expectTruthy === true && !result) {
    failures.push(
      `expectTruthy: ожидалось truthy-значение, получено ${describeEvalResult(result)}`,
    );
  }

  if (
    step.expectEquals !== undefined &&
    !isDeepStrictEqual(result, step.expectEquals)
  ) {
    failures.push(
      `expectEquals: ожидалось ${describeEvalResult(step.expectEquals)}, ` +
        `получено ${describeEvalResult(result)}`,
    );
  }

  return failures.length === 0
    ? { ok: true, message: "" }
    : { ok: false, message: failures.join("; ") };
}

/**
 * Оборачивает промис явным таймаутом.
 *
 * `page.evaluate()` (в отличие от локаторов Playwright — `toBeVisible`,
 * `toHaveURL` и т.п.) не принимает собственный `timeout` и по умолчанию ждёт
 * бесконечно. Эта обёртка даёт шагу `eval_js` предсказуемый бюджет.
 *
 * ОГРАНИЧЕНИЕ: если авторский JS блокирует основной поток страницы
 * (синхронный бесконечный цикл), таймер сработает НА СТОРОНЕ ТЕСТА (шаг будет
 * помечен упавшим по таймауту) — но само исполнение внутри страницы это не
 * прерывает, страница может остаться подвисшей до конца прогона/браузера.
 *
 * @param promise Исходный промис (в проде — `page.evaluate(...)`).
 * @param ms Бюджет в миллисекундах.
 * @param message Текст ошибки при срабатывании таймаута.
 * @returns То же значение, что и `promise`, либо реджект по таймауту/исходной ошибке.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err as Error);
      },
    );
  });
}

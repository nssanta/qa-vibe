import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Визуальные проверки вёрстки: обёртки над `toHaveScreenshot()` с едиными
 * настройками, чтобы пиксельные снапшоты были стабильны между прогонами.
 *
 * Правила использования:
 * - эталоны хранятся в git рядом со спекой (`*.spec.ts-snapshots/`), отдельно
 *   на каждую платформу (Playwright сам добавляет суффикс проекта/ОС);
 * - всё динамичное (аватарки, таймстемпы, стримящийся текст) — маскировать;
 * - первый прогон на новой машине создаёт эталон (`--update-snapshots`).
 */

/** Максимальная допустимая доля отличающихся пикселей (антиалиасинг шрифтов и т.п.). */
const DEFAULT_MAX_DIFF_RATIO = 0.02;

export interface VisualOptions {
  /** Локаторы динамичных зон, которые надо замаскировать. */
  mask?: Locator[];
  /** Переопределение допуска на дифф (0..1). */
  maxDiffPixelRatio?: number;
  /** Снимать всю страницу, а не только вьюпорт. */
  fullPage?: boolean;
}

/**
 * Проверяет страницу пиксельным снапшотом с отключёнными анимациями и скрытой кареткой.
 *
 * @param page   страница Playwright
 * @param name   имя эталона (например, `login-page.png`)
 * @param opts   маски и допуски
 */
export async function expectPageSnapshot(
  page: Page,
  name: string,
  opts: VisualOptions = {},
): Promise<void> {
  await expect(page).toHaveScreenshot(name, {
    animations: "disabled",
    caret: "hide",
    mask: opts.mask,
    maxDiffPixelRatio: opts.maxDiffPixelRatio ?? DEFAULT_MAX_DIFF_RATIO,
    fullPage: opts.fullPage ?? false,
  });
}

/**
 * Проверяет отдельный элемент пиксельным снапшотом (например, карточку, диалог).
 *
 * @param locator элемент
 * @param name    имя эталона
 * @param opts    маски и допуски
 */
export async function expectElementSnapshot(
  locator: Locator,
  name: string,
  opts: VisualOptions = {},
): Promise<void> {
  await expect(locator).toHaveScreenshot(name, {
    animations: "disabled",
    caret: "hide",
    mask: opts.mask,
    maxDiffPixelRatio: opts.maxDiffPixelRatio ?? DEFAULT_MAX_DIFF_RATIO,
  });
}

/**
 * Проверяет взаимное расположение двух элементов: `above` должен быть строго выше
 * `below` (по нижней/верхней границе bounding box). Полезно как дешёвый layout-ассерт
 * без пиксельного эталона.
 */
export async function expectAbove(
  above: Locator,
  below: Locator,
): Promise<void> {
  const a = await above.boundingBox();
  const b = await below.boundingBox();
  expect(a, "верхний элемент должен быть видим (boundingBox)").not.toBeNull();
  expect(b, "нижний элемент должен быть видим (boundingBox)").not.toBeNull();
  expect(
    a!.y + a!.height,
    "элемент должен располагаться выше",
  ).toBeLessThanOrEqual(b!.y + 1);
}

/** Проверяет, что элемент целиком помещается во вьюпорт (не обрезан и не за экраном). */
export async function expectWithinViewport(
  page: Page,
  locator: Locator,
): Promise<void> {
  const viewport = page.viewportSize();
  expect(viewport, "у страницы должен быть задан viewport").not.toBeNull();
  const box = await locator.boundingBox();
  expect(box, "элемент должен быть видим (boundingBox)").not.toBeNull();
  expect(box!.x, "элемент левее вьюпорта").toBeGreaterThanOrEqual(-1);
  expect(box!.y, "элемент выше вьюпорта").toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, "элемент обрезан справа").toBeLessThanOrEqual(
    viewport!.width + 1,
  );
  expect(box!.y + box!.height, "элемент обрезан снизу").toBeLessThanOrEqual(
    viewport!.height + 1,
  );
}

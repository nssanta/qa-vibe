import type { CSSProperties } from "react";

/** Stable accents for generic catalogue categories; unknown suites use a neutral fallback. */
const CATEGORY_HUE_ORDER: readonly string[] = [
  "auth-methods",
  "custom",
  "daily",
  "demo",
  "manual",
  "regression",
  "smoke",
];

/** Имя suite/папки → безопасный для CSS custom property вид (только a-z0-9-). */
function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Известна ли категория (заведён выделенный hue) — используется там, где акцент
 * должен рисоваться ТОЛЬКО для распознанных имён (напр. свои папки в «Мои
 * папки»: их называют произвольно, показывать нейтральный дот на КАЖДОЙ такой
 * папке было бы шумом, а не акцентом).
 *
 * @param name Имя suite/папки для проверки.
 * @return true, если для имени заведён отдельный `--cat-*` токен.
 */
export function isKnownCatalogCategory(name: string): boolean {
  return CATEGORY_HUE_ORDER.includes(slugify(name));
}

/**
 * CSS-значение (`var(--cat-...)`) для акцента suite/категории каталога.
 * Неизвестное имя — приглушённый общий fallback (см. isKnownCatalogCategory,
 * если нужно решить, рисовать акцент вообще или нет).
 *
 * @param name Имя suite/категории как оно приходит из каталога
 *   (`ScenarioMeta.suites[i]` или `CatalogGroup.name`).
 * @return Готовое CSS-значение вида `var(--cat-daily)`.
 */
export function categoryAccentVar(name: string): string {
  const slug = slugify(name);
  return CATEGORY_HUE_ORDER.includes(slug)
    ? `var(--cat-${slug})`
    : "var(--cat-fallback)";
}

/** CSS custom property --suite-accent как часть style — TS не знает о произвольных custom properties. */
export type AccentStyle = CSSProperties & { "--suite-accent"?: string };

/**
 * Готовый style-объект с переменной `--suite-accent` для конкретной
 * suite/папки — вешается на контейнер (аккордеон suite, секция папки),
 * а CSS-правила (styles.css/catalog-extra.css) читают её через
 * `var(--suite-accent, var(--cat-fallback))`.
 *
 * @param name Имя suite/категории.
 */
export function suiteAccentStyle(name: string): AccentStyle {
  return { "--suite-accent": categoryAccentVar(name) };
}

/** Фиксированный акцент раздела «Мои папки» (не suite — весь раздел целиком). */
export const MY_FOLDERS_ACCENT_STYLE: AccentStyle = {
  "--suite-accent": "var(--cat-my-folders)",
};

/** Фиксированный акцент раздела «Мои наборы» (не suite — весь раздел целиком). */
export const MY_SETS_ACCENT_STYLE: AccentStyle = {
  "--suite-accent": "var(--cat-my-sets)",
};

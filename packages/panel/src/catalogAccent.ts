import type { CSSProperties } from "react";

/**
 * Акцентные цвета категорий каталога («свечение групп», issue #29).
 *
 * Владелец попросил у каждой suite-категории каталога — «auth-methods»,
 * «custom», «daily», «demo», «manual», «regression», «smoke», «tiers» —
 * немного другой цвет (тонкий акцент: полоска/дот/мягкое свечение, а НЕ
 * заливка), плюс те же два постоянных раздела каталога — «Мои папки» и
 * «Мои наборы» — получают свои акценты (не suite, а весь раздел целиком).
 *
 * Палитра — 10 ФИКСИРОВАННЫХ различимых hue, назначаются в фиксированном
 * порядке (НЕ генерируются циклически, НЕ зависят от выбранной темы):
 *   - первые 8 слотов — категориальная dataviz-палитра для тёмных
 *     поверхностей (соседние пары провалидированы по CVD ΔE), назначенные
 *     8 suite строго по алфавиту, как их перечислил владелец;
 *   - ещё 2 слота ("Мои папки"/"Мои наборы") — та же светлота/насыщенность,
 *     подобраны в двух ранее незанятых промежутках цветового круга (между
 *     жёлтым/зелёным и между фиолетовым/пурпурным), чтобы не путаться с
 *     основными восемью.
 *
 * Сами hex — НЕ здесь, а в styles.css как `--cat-*` custom properties (в
 * одном месте, у остальных токенов тем) — этот модуль отвечает только за
 * ИМЯ → нужный токен. Токены НАМЕРЕННО абсолютные (не выводятся из
 * var(--accent) активной темы), в отличие от --cat-tint в sidebar-nav.css:
 * там категория сознательно "звучит в тон" теме, а здесь наоборот — suite
 * обязана читаться ОДНИМ И ТЕМ ЖЕ оттенком во всех 7 пресетах, иначе в
 * монохромных фосфорных темах разные категории схлопнутся в один цвет.
 *
 * Расширение: когда в каталоге появится 9-я «настоящая» suite — дописать
 * её имя в CATEGORY_HUE_ORDER и завести для неё `--cat-<slug>` в
 * styles.css (в блоке "Каталог: фиксированные акценты категорий") с ещё не
 * занятым hue. Пока новой строки нет — suite получает --cat-fallback
 * (нейтральный приглушённый), ничего не ломается.
 */
const CATEGORY_HUE_ORDER: readonly string[] = [
  "auth-methods",
  "custom",
  "daily",
  "demo",
  "manual",
  "regression",
  "smoke",
  "tiers",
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

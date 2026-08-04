import { test, expect } from '../../../src/fixtures/web';
import { WebApp } from '../../../src/selectors/web';
import type { Locator, Page } from '@playwright/test';

// Selectors not yet in WebApp (src/selectors/web.ts) — declared locally per PORTING_GUIDE,
// как в settings-theme.spec.ts / settings-language.spec.ts (соседних файлах этого раздела).
async function gotoSettings(page: Page): Promise<void> {
  const app = new WebApp(page);
  await app.robustGoto('/settings');
  await app.acceptCookies();
}

function settingsTab(page: Page, name: 'language' | 'appearance'): Locator {
  const patterns: Record<'language' | 'appearance', RegExp> = {
    language: /^(Язык|Language)$/,
    appearance: /^(Персонализация|Personalization)$/,
  };
  return page.getByRole('button', { name: patterns[name] }).first();
}

function themeButton(page: Page, mode: 'light' | 'dark'): Locator {
  const patterns: Record<'light' | 'dark', RegExp> = {
    light: /^(Светлая|Light)$/,
    dark: /^(Тёмная|Dark)$/,
  };
  return page.getByRole('button', { name: patterns[mode] }).first();
}

/**
 * Контейнер строки «Цвет акцента». Прочитано в maracuya_web
 * src/components/Settings/components/AppearanceSettings.tsx (проверено 2026-08-04):
 *
 *   <div ref={accentRef} className="relative mt-7">        ← нужный контейнер (2 уровня div вверх)
 *     <div className="inline-flex items-center gap-2">     ← 1 уровень div вверх (обёртка триггера)
 *       <span>Цвет акцента</span>
 *       <button ref={accentTriggerRef} className="mc-set-btn mc-wash-btn">...</button>
 *     </div>
 *     {accentOpen && (
 *       <div ref={accentMenuRef} className="absolute ...">  ← сиблинг обёртки триггера, НЕ её потомок
 *         {ACCENT_OPTIONS.map(...)}                          ← строки, тоже button.mc-set-btn.mc-wash-btn
 *       </div>
 *     )}
 *   </div>
 *
 * Поднимаемся по xpath ровно на 2 уровня <div> от текста метки — до общего
 * родителя триггера и (при открытии) выпадающего списка. Это принципиально:
 * класс "mc-set-btn mc-wash-btn" НЕ уникален для акцента — те же два класса
 * носят кнопки переключения режима отправки сообщения (Enter / Mod+Enter) ниже
 * на той же странице настроек. Без скоупа на этот контейнер `.mc-wash-btn`
 * без разбора зацепил бы и их.
 */
function accentContainer(page: Page): Locator {
  return page.getByText(/^(Цвет акцента|Accent color)$/).locator('xpath=ancestor::div[2]');
}

/** Триггер-кнопка с текущим акцентом. Внутри контейнера она всегда первая по
 * DOM-порядку (обёртка триггера предшествует в JSX условно рендерящемуся
 * списку), поэтому `.first()` устойчив независимо от того, открыт список или нет. */
function accentTrigger(page: Page): Locator {
  return accentContainer(page).locator('button.mc-set-btn.mc-wash-btn').first();
}

/**
 * Раскрытый список вариантов акцента — единственный `div.absolute` внутри
 * контейнера (обёртка триггера класса "absolute" не носит). Строки читаем
 * именно отсюда, а не из всего контейнера: когда открыт список и в нём уже
 * есть выбранный ранее вариант (например «Красный»), триггер показывает ту же
 * русскую подпись «Красный» — getByRole по имени без этого скоупа совпал бы
 * сразу с двумя кнопками (триггер + строка списка).
 */
function accentMenu(page: Page): Locator {
  return accentContainer(page).locator('div.absolute').first();
}

/** Русские/английские подписи вариантов акцента — из
 * src/i18n/locales/{ru,en}/settings.json → appearance.accent.* (проверено 2026-08-04). */
function accentOption(page: Page, key: 'default' | 'red' | 'contrast'): Locator {
  const patterns: Record<'default' | 'red' | 'contrast', RegExp> = {
    default: /^(По умолчанию|Default)$/,
    red: /^(Красный|Red)$/,
    contrast: /^(Контрастный|Contrast)$/,
  };
  return accentMenu(page).getByRole('button', { name: patterns[key] }).first();
}

/** Открыть список акцентов и выбрать вариант по ключу; ждём закрытия списка —
 * клик по строке одновременно вызывает setAccent(...) и закрывает меню
 * (AppearanceSettings.tsx), так что закрытие — надёжный сигнал «выбор применён». */
async function selectAccent(page: Page, key: 'default' | 'red' | 'contrast'): Promise<void> {
  await accentTrigger(page).click();
  await expect(accentMenu(page)).toBeVisible({ timeout: 5_000 });
  await accentOption(page, key).click();
  await expect(accentMenu(page)).toBeHidden({ timeout: 5_000 });
}

// Ровно тот набор переменных, что ставит/снимает applyAccent() —
// src/store/personalizationStore.ts, константа ACCENT_VARS (проверено 2026-08-04).
const ACCENT_VARS = [
  '--mc-accent',
  '--mc-accent2',
  '--mc-accent-lt',
  '--mc-accent-rgb',
  '--mc-accent-ink',
  '--mc-accent-sh',
] as const;
type AccentVarName = (typeof ACCENT_VARS)[number];

/**
 * Значения переменных акцента СТРОГО из инлайн-стиля <html> —
 * `documentElement.style.getPropertyValue(...)`, а не `getComputedStyle`.
 * Это принципиально для теста «По умолчанию»: applyAccent('default') снимает
 * переопределение через `style.removeProperty`, но globals.css всё равно
 * задаёт для этих же имён переменных дефолтные значения на уровне темы —
 * getComputedStyle вернул бы ИХ (непустую строку) и тест на «переменных нет»
 * ложно прошёл бы даже при поломанном removeProperty. Инлайн-стиль — это
 * ровно то, чем applyAccent управляет, поэтому только через него и проверяем.
 * По той же причине не сверяемся со скриншотом — цвет акцента почти нигде не
 * виден на самой странице настроек, а инлайн-переменная — прямой контракт кода.
 */
async function readAccentVars(page: Page): Promise<Record<AccentVarName, string>> {
  const raw = await page.evaluate((vars: readonly string[]) => {
    const style = document.documentElement.style;
    const out: Record<string, string> = {};
    for (const name of vars) out[name] = style.getPropertyValue(name);
    return out;
  }, ACCENT_VARS);
  return raw as Record<AccentVarName, string>;
}

/** Поле `accent` из localStorage["personalization"] (zustand persist,
 * ключ задан в personalizationStore.ts: `{ name: "personalization" }`). */
async function storedAccent(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('personalization');
    if (!raw) return undefined;
    try {
      return JSON.parse(raw)?.state?.accent as string | undefined;
    } catch {
      return undefined;
    }
  });
}

/**
 * Гостю раздел «Персонализация» доступен без входа. Как и тема (см.
 * settings-theme.spec.ts), цвет акцента хранится только в localStorage браузера
 * (ключ "personalization") — на сервер для гостя не уходит, поэтому риска
 * утечки между QA-сессиями через сам аккаунт нет. Но общий guest storageState
 * (.auth) переживает между тестами и файлами ЭТОГО прогона, так что afterEach
 * всегда возвращает акцент на «По умолчанию» и тему на светлую — иначе
 * следующий тест (в этом файле, в settings-theme.spec.ts или в любом другом,
 * где важен внешний вид) стартует с чужим состоянием.
 */
test.describe('web · гостевые настройки · цвет акцента', () => {
  test.beforeEach(async ({ page }) => {
    await gotoSettings(page);
    await expect(settingsTab(page, 'appearance')).toBeVisible({ timeout: 20_000 });
    await settingsTab(page, 'appearance').click();
    await expect(accentTrigger(page)).toBeVisible({ timeout: 20_000 });
  });

  test.afterEach(async ({ page }) => {
    // Восстановление — лучше-эффортное: если тест упал раньше, чем добрался до
    // раздела акцента, не мешаем прогону соседних тестов ошибкой в cleanup.
    await accentTrigger(page)
      .click()
      .then(() => accentOption(page, 'default').click())
      .catch(() => {});
    await themeButton(page, 'light').click().catch(() => {});
  });

  test('выбор цвета акцента меняет переменные оформления и переживает перезагрузку', async ({ page }) => {
    await selectAccent(page, 'red');

    // Все 6 переменных проставлены (непусты), а --mc-accent — точный hex из
    // PALETTE.red (src/store/personalizationStore.ts, проверено 2026-08-04).
    const vars = await readAccentVars(page);
    for (const name of ACCENT_VARS) {
      expect(vars[name], `переменная ${name} должна быть проставлена`).not.toBe('');
    }
    expect(vars['--mc-accent']).toBe('#d53f3f');

    expect(await storedAccent(page)).toBe('red');

    // robustReload переживает тот же холодный SPA-стартап, что и robustGoto —
    // ждём возвращения триггера акцента, подтверждающего, что раздел
    // «Персонализация» остался открытым (URL несёт ?section=appearance) и стор
    // успел перегидратироваться.
    await new WebApp(page).robustReload(accentTrigger(page));

    // onRehydrateStorage (personalizationStore.ts) вызывает applyAccent(state.accent)
    // сразу после гидратации — переменные должны восстановиться без повторного клика.
    const varsAfterReload = await readAccentVars(page);
    for (const name of ACCENT_VARS) {
      expect(varsAfterReload[name], `после перезагрузки переменная ${name} должна остаться проставленной`).not.toBe(
        '',
      );
    }
    expect(varsAfterReload['--mc-accent']).toBe('#d53f3f');
    expect(await storedAccent(page)).toBe('red');
  });

  test('"По умолчанию" убирает переменные акцента, а не подменяет их', async ({ page }) => {
    // Сначала выбираем любой не-дефолтный цвет, чтобы проверка ниже была
    // содержательной (иначе «переменных нет» было бы верно и без всякого кода).
    await selectAccent(page, 'red');
    const varsBeforeReset = await readAccentVars(page);
    expect(varsBeforeReset['--mc-accent']).not.toBe('');

    await selectAccent(page, 'default');

    // applyAccent('default') делает root.style.removeProperty(...) для всех 6
    // переменных (а НЕ ставит какое-то «дефолтное» значение вроде dot-цвета
    // #7a4ca0 из ACCENT_OPTIONS — тот кружок только для превью в списке).
    // Поэтому контракт теста — именно ОТСУТСТВИЕ инлайн-свойства.
    const vars = await readAccentVars(page);
    for (const name of ACCENT_VARS) {
      expect(vars[name], `переменная ${name} должна быть снята через removeProperty`).toBe('');
    }
    expect(await storedAccent(page)).toBe('default');
  });

  test('"Контрастный" переприменяется при смене темы', async ({ page }) => {
    // Явно фиксируем стартовую тему — смена темы сама по себе покрыта
    // settings-theme.spec.ts, здесь тема нужна только как фон для проверки
    // переприменения акцента.
    await themeButton(page, 'light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await selectAccent(page, 'contrast');

    // Светлая тема → тёмный контраст (ThemeContext.tsx: dark = data-theme === "night").
    // Значения — из applyAccent(), ветка contrast/!dark (personalizationStore.ts, 2026-08-04).
    let vars = await readAccentVars(page);
    expect(vars['--mc-accent']).toBe('#2b2b2b');
    expect(vars['--mc-accent-ink']).toBe('#ffffff');

    await themeButton(page, 'dark').click();
    // ThemeContext.tsx переприменяет applyAccent(accent) синхронно в том же
    // requestAnimationFrame, где выставляется data-theme — дожидаемся смены
    // атрибута (у expect есть автоповтор), после чего переменные акцента уже
    // гарантированно пересчитаны.
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

    // Тот же выбранный акцент «Контрастный» теперь даёт ДРУГОЙ hex — значения
    // светлой и тёмной ветки в коде буквально зеркальны друг другу.
    vars = await readAccentVars(page);
    expect(vars['--mc-accent']).toBe('#ffffff');
    expect(vars['--mc-accent-ink']).toBe('#2b2b2b');
  });
});

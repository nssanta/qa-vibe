/**
 * Расширение словаря шагов ИИ-ассистента поверх `@qa/catalog` (задача #40 —
 * регистрация `eval_js` в словаре, которым ИИ-«дворецкий» пользуется при
 * сборке/правке сценариев).
 *
 * `eval_js` ЕЩЁ не добавлен в `@qa/catalog` (правка схемы `StepsSchema` —
 * отдельная, уже согласованная лидом работа ВНЕ этого пакета; см. задачу:
 * «catalog определяет схему отдельно — считать, что она примет контракт»).
 * Пока каталог не знает о нём, регистрируем шаблон ЗДЕСЬ (control-only) и
 * подмешиваем к `STEP_TEMPLATES` там, где строится словарь для промпта LLM
 * (`draft.ts` → `stepsReference()`, переиспользуется и `agentLoop.ts`) и где
 * панель/бот запрашивают белый список (`GET /ai/step-templates`).
 *
 * Контракт шага (зафиксирован лидом, задача #40):
 * ```
 * { type: "eval_js", expression: string, label?: string,
 *   expectTruthy?: boolean, expectEquals?: <json> }
 * ```
 * Валидируется `StepsSchema` (@qa/catalog, вне рамок этой задачи — схема
 * там своя, здесь только словарь/промпт).
 */

import type { StepParamDoc, StepTemplateDoc } from "@qa/catalog";
import { STEP_TEMPLATES, stepTemplatesForPacks } from "@qa/catalog";

/**
 * Шаблон шага со свободным `type` (не литерал `StepType` @qa/catalog) — нужен,
 * чтобы описать шаг ДО его появления в самой схеме каталога (см. докстринг
 * модуля). Структурно совпадает с {@link StepTemplateDoc} везде, где шаблон
 * читается только как текст (`stepsReference`/`GET /ai/step-templates`) —
 * оба места принимают объединение `StepTemplateDoc | ExtraStepTemplateDoc`.
 */
export interface ExtraStepTemplateDoc {
  type: string;
  description: string;
  params: StepParamDoc[];
}

/**
 * Доп. шаблоны шагов сверх `@qa/catalog` `STEP_TEMPLATES` (сейчас — только
 * `eval_js`, задача #40).
 */
const EXTRA_STEP_TEMPLATES: readonly ExtraStepTemplateDoc[] = [
  {
    type: "eval_js",
    description:
      "Выполнить JS-выражение в контексте страницы и (опционально) проверить " +
      "результат. КРАЙНИЙ инструмент — используй, ТОЛЬКО когда состояние или " +
      "проверку НЕЛЬЗЯ выразить видимым текстом/DOM-шагами белого списка " +
      "(element_visible/expect_text/expect_attribute/expect_count и т.п.): " +
      "например значение из window/localStorage, вычисляемое свойство, " +
      "агрегат по списку элементов. НИКОГДА не используй для чтения/утечки " +
      "секретов (токенов, паролей, кук сессии). expression должен быть " +
      "коротким и детерминированным — без Math.random()/Date.now() в условиях " +
      "проверки и без побочных эффектов на состояние приложения.",
    params: [
      {
        name: "expression",
        type: "string",
        required: true,
        description:
          "JS-выражение (не оператор/statement), исполняется в контексте " +
          "страницы. Короткое и детерминированное, без побочных эффектов.",
      },
      {
        name: "label",
        type: "string",
        required: false,
        description:
          "Человекочитаемая подпись шага (для отчёта/журнала шагов).",
      },
      {
        name: "expectTruthy",
        type: "boolean",
        required: false,
        description:
          "Если true — шаг падает, когда результат expression НЕ truthy.",
      },
      {
        name: "expectEquals",
        type: "any/json",
        required: false,
        description:
          "Если задано — шаг падает, когда результат expression НЕ равен " +
          "(глубокое сравнение) этому значению.",
      },
    ],
  },
];

/**
 * Полный словарь шагов для промпта LLM и `GET /ai/step-templates`: каталог
 * `@qa/catalog` + доп. шаблоны control-plane (сейчас — `eval_js`, задача #40).
 */
export function allStepTemplates(
  packRefs?: Array<{ id: string; version?: string }>,
): readonly (StepTemplateDoc | ExtraStepTemplateDoc)[] {
  const base = packRefs ? stepTemplatesForPacks(packRefs) : STEP_TEMPLATES;
  const known = new Set<string>(base.map((template) => template.type));
  return [
    ...base,
    ...EXTRA_STEP_TEMPLATES.filter((template) => !known.has(template.type)),
  ];
}

/**
 * Доп. инструкция промпту LLM: КОГДА и КАК безопасно применять `eval_js`
 * (задача #40) — добавляется в системные промпты черновика/правки/агента
 * РЯДОМ со списком шагов (см. `draft.ts`/`agentLoop.ts`).
 */
export const EVAL_JS_GUIDANCE = [
  "Про шаг eval_js (advanced, крайний инструмент): исполняет JS-выражение на",
  "странице и может сверить результат (expectTruthy/expectEquals). Сначала",
  "ВСЕГДА пробуй выразить проверку видимым текстом/DOM-шагами белого списка",
  "(element_visible/expect_text/expect_attribute и т.п.) — используй eval_js,",
  "только если это правда невозможно. НИКОГДА не используй eval_js для",
  "чтения/раскрытия токенов, паролей, кук сессии или иных секретов.",
  "expression — короткий и детерминированный (без Math.random()/Date.now() в",
  "условиях проверки, без побочных эффектов на состояние приложения).",
].join("\n");

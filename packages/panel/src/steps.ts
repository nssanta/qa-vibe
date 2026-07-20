/**
 * Помощники конструктора шагов кастомного сценария (Фаза 5, мастер «Новый тест»).
 *
 * Форма шагов приходит с бэка как белый список шаблонов (`GET /ai/step-templates`,
 * тип StepTemplateDoc) — ЕДИНЫЙ источник истины о полях. Панель НЕ дублирует
 * zod-схему из `@qa/catalog` (она бы разъехалась), поэтому:
 *   - редактор рендерит поля обобщённо по `template.params`;
 *   - здесь — лишь human-подписи, фабрика пустого шага и клиентская валидация «на
 *     лету» (та же логика, что на бэке: обязательность, XOR selector|text, wait≤10).
 * Авторитетная проверка всё равно на control-plane при сохранении.
 */

import type { DraftStep, StepParamDoc, StepTemplateDoc } from "./types";

/** Короткая русская подпись типа шага (для заголовка карточки-шага). */
export const STEP_TYPE_LABEL: Record<string, string> = {
  open_page: "Открыть страницу",
  element_visible: "Проверить: элемент виден",
  click: "Кликнуть",
  fill: "Заполнить поле",
  expect_text: "Проверить: есть текст",
  expect_no_errors: "Проверить: нет ошибок",
  chat_ask: "Спросить бота (чат)",
  chat_expect_reply: "Дождаться ответа бота",
  wait: "Пауза",
};

/** Русская подпись типа шага (фолбэк — сам тип). */
export function stepTypeLabel(type: string): string {
  return STEP_TYPE_LABEL[type] ?? type;
}

/**
 * Глиф-иконка типа шага — единый набор для таймлайна редактора, меню
 * добавления и панели «Что умеет ИИ». Моно-глифы вместо эмодзи: держат
 * терминальный тон и ровно ложатся в моноширинную сетку.
 */
export const STEP_GLYPH: Record<string, string> = {
  open_page: "▤",
  element_visible: "⊙",
  click: "►",
  fill: "✎",
  expect_text: "≡",
  expect_no_errors: "⊘",
  chat_ask: "✉",
  chat_expect_reply: "↩",
  wait: "⏱",
};

/** Глиф типа шага (фолбэк — нейтральный ромб). */
export function stepGlyph(type: string): string {
  return STEP_GLYPH[type] ?? "◇";
}

/** Параметр шага — массив строк (например `containsAny`)? */
export function isArrayParam(param: StepParamDoc): boolean {
  return param.type.endsWith("[]");
}

/** Параметр шага — число (например `seconds`, `minLength`)? */
export function isNumberParam(param: StepParamDoc): boolean {
  return param.type === "number";
}

/**
 * Собрать пустой шаг заданного типа с полями-заготовками под каждый параметр.
 *
 * @param template Шаблон шага из белого списка.
 * @returns Новый DraftStep `{ type, ...пустые поля }`.
 */
export function emptyStepFor(template: StepTemplateDoc): DraftStep {
  const step: DraftStep = { type: template.type };
  for (const p of template.params) {
    if (isArrayParam(p)) step[p.name] = [];
    else step[p.name] = "";
  }
  return step;
}

/** Прочитать строковое значение поля шага (для контролируемого input). */
export function readStringField(step: DraftStep, name: string): string {
  const v = step[name];
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return "";
}

/** Прочитать массив-строк поля шага как одну строку (по одному значению в строке). */
export function readArrayFieldAsText(step: DraftStep, name: string): string {
  const v = step[name];
  return Array.isArray(v) ? v.map((x) => String(x)).join("\n") : "";
}

/**
 * Клиентская валидация одного шага (сообщения по-русски, «на лету»).
 * Повторяет ключевые правила бэка — не заменяет их, а даёт мгновенную подсказку.
 *
 * @param step Редактируемый шаг.
 * @param template Шаблон этого типа (или undefined, если тип неизвестен).
 * @returns Список ошибок (пустой — шаг валиден на клиенте).
 */
export function validateDraftStep(
  step: DraftStep,
  template: StepTemplateDoc | undefined,
): string[] {
  const errors: string[] = [];
  if (template === undefined) {
    errors.push(`Неизвестный тип шага «${step.type}».`);
    return errors;
  }

  // Обязательные параметры (кроме тех, что участвуют в XOR — их проверяем ниже).
  const xorPair = step.type === "element_visible" || step.type === "click";
  for (const p of template.params) {
    if (xorPair && (p.name === "selector" || p.name === "text")) continue;
    if (!p.required) continue;
    if (isNumberParam(p)) {
      const raw = step[p.name];
      if (
        raw === "" ||
        raw === undefined ||
        raw === null ||
        Number.isNaN(Number(raw))
      ) {
        errors.push(`Заполни поле «${p.name}» (число).`);
      }
    } else if (readStringField(step, p.name).trim() === "") {
      errors.push(`Заполни поле «${p.name}».`);
    }
  }

  // Взаимоисключающие selector | text — нужен ровно один.
  if (xorPair) {
    const hasSelector = readStringField(step, "selector").trim() !== "";
    const hasText = readStringField(step, "text").trim() !== "";
    if (hasSelector === hasText) {
      errors.push("Укажи ровно одно: либо selector, либо text.");
    }
  }

  // wait: 0 < seconds ≤ 10.
  if (step.type === "wait") {
    const s = Number(step.seconds);
    if (!Number.isNaN(s) && (s <= 0 || s > 10)) {
      errors.push("Пауза должна быть больше 0 и не больше 10 секунд.");
    }
  }

  // chat_expect_reply.minLength — положительное целое (если задано).
  if (step.type === "chat_expect_reply") {
    const raw = step.minLength;
    if (raw !== "" && raw !== undefined && raw !== null) {
      const n = Number(raw);
      if (Number.isNaN(n) || n <= 0 || !Number.isInteger(n)) {
        errors.push("minLength — целое число больше 0.");
      }
    }
  }

  return errors;
}

/**
 * Привести редактируемые шаги к виду, который принимает бэк: числовые поля → number,
 * пустые необязательные поля выкидываем, массивы чистим от пустых строк.
 *
 * @param steps Шаги из редактора.
 * @param templatesByType Карта шаблонов по типу (для знания типов полей).
 * @returns Шаги, готовые к POST/PUT.
 */
export function normalizeSteps(
  steps: DraftStep[],
  templatesByType: Map<string, StepTemplateDoc>,
): DraftStep[] {
  return steps.map((step) => {
    const template = templatesByType.get(step.type);
    const out: DraftStep = { type: step.type };
    if (template === undefined) return { ...step };
    for (const p of template.params) {
      const raw = step[p.name];
      if (isArrayParam(p)) {
        const arr = Array.isArray(raw)
          ? raw.map((x) => String(x).trim()).filter((x) => x !== "")
          : [];
        if (arr.length > 0) out[p.name] = arr;
      } else if (isNumberParam(p)) {
        if (
          raw !== "" &&
          raw !== undefined &&
          raw !== null &&
          !Number.isNaN(Number(raw))
        ) {
          out[p.name] = Number(raw);
        }
      } else {
        const s =
          typeof raw === "string" ? raw : raw === undefined ? "" : String(raw);
        // value у fill может быть пустой строкой намеренно — поле обязательно, но
        // пустое значение допустимо (вписать пустоту). Прочие пустые — не шлём.
        if (s !== "" || (p.required && p.name === "value")) out[p.name] = s;
      }
    }
    return out;
  });
}

/**
 * Короткое человекочитаемое резюме шага (для свёрнутой карточки таймлайна и
 * сводки перед сохранением). Тон — как в живой речи: «Открыть /chat»,
 * «Спросить бота: „…"», без технических подписей типа.
 */
export function describeDraftStep(step: DraftStep): string {
  const s = (name: string): string => readStringField(step, name);
  const q = (v: string, max = 48): string => {
    const t = v.trim();
    return t === "" ? "—" : `„${t.length > max ? t.slice(0, max) + "…" : t}"`;
  };
  switch (step.type) {
    case "open_page":
      return `Открыть ${s("path") || "—"}`;
    case "element_visible":
      return `Проверить: виден ${s("name") || s("text") || s("selector") || "элемент"}`;
    case "click":
      return `Кликнуть ${s("name") || s("text") || s("selector") || "—"}`;
    case "fill":
      return `Заполнить ${s("name") || s("selector") || "поле"}`;
    case "expect_text":
      return `Проверить текст: ${q(s("contains"))}`;
    case "expect_no_errors":
      return "Проверить: нет ошибок на странице";
    case "chat_ask":
      return `Спросить бота: ${q(s("message"))}`;
    case "chat_expect_reply":
      return "Дождаться ответа бота";
    case "wait":
      return `Пауза ${s("seconds") || "?"} с`;
    default:
      return stepTypeLabel(step.type);
  }
}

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
  // Шаги генерации/визуалки (добавлены ранее).
  select_model: "Выбрать модель",
  expect_download: "Проверить: скачан файл",
  expect_single_window: "Проверить: одно окно",
  visual_check: "Визуальная проверка",
  expect_not_frozen: "Проверить: не завис",
  // Расширенный набор (generic UI + чат-домен + агенты + файл).
  reload_page: "Перезагрузить страницу",
  press_key: "Нажать клавишу",
  expect_url: "Проверить: URL",
  expect_hidden: "Проверить: элемент скрыт",
  expect_count: "Проверить: количество",
  expect_attribute: "Проверить: атрибут",
  rename_chat: "Переименовать чат",
  delete_chat: "Удалить чат",
  regenerate: "Перегенерировать ответ",
  reply_message: "Ответить на сообщение",
  delete_message: "Удалить сообщение",
  create_agent: "Создать агента",
  delete_agent: "Удалить агента",
  upload_file: "Приложить файл",
  upload_asset: "Приложить тестовый файл",
  expect_image_output: "Проверить изображение-результат",
  // Крайний инструмент — произвольный JS в контексте страницы (задача #40).
  eval_js: "Выполнить JS-выражение",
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
  select_model: "⚙",
  expect_download: "⇩",
  expect_single_window: "▢",
  visual_check: "◲",
  expect_not_frozen: "⏳",
  reload_page: "↻",
  press_key: "⌨",
  expect_url: "⚲",
  expect_hidden: "⊗",
  expect_count: "#",
  expect_attribute: "▦",
  rename_chat: "✏",
  delete_chat: "✕",
  regenerate: "↺",
  reply_message: "↰",
  delete_message: "⌦",
  create_agent: "✚",
  delete_agent: "⊟",
  upload_file: "⊕",
  upload_asset: "⇧",
  expect_image_output: "▣",
  eval_js: "λ",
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

/** Параметр шага — булево (например `expectTruthy` шага `eval_js`, задача #40)? */
export function isBooleanParam(param: StepParamDoc): boolean {
  return param.type === "boolean";
}

/**
 * Параметр шага — произвольное JSON-значение (например `expectEquals` шага
 * `eval_js`, задача #40)? Бэк описывает такой тип строкой `"any/json"`
 * (см. control/src/llm/stepVocabulary.ts EXTRA_STEP_TEMPLATES).
 */
export function isJsonParam(param: StepParamDoc): boolean {
  return param.type === "any/json";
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
    else if (isBooleanParam(p)) step[p.name] = false;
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

/** Прочитать булево значение поля шага (для чекбокса) — нестрого true ⇒ false. */
export function readBooleanField(step: DraftStep, name: string): boolean {
  return step[name] === true;
}

/**
 * Проверить, что строка — валидный JSON (для поля типа `any/json`, задача
 * #40). Пустая строка (поле не заполнено — необязательный параметр) считается
 * валидной: значит, параметр просто не задан.
 *
 * @param raw Сырой текст textarea.
 * @returns `true`, если строка пуста либо парсится как JSON.
 */
export function isValidJsonField(raw: string): boolean {
  if (raw.trim() === "") return true;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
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

  // Пара взаимоисключающих полей «ровно один из двух» для данного типа шага.
  const exactlyOneXor: [string, string] | null =
    step.type === "element_visible" ||
    step.type === "click" ||
    step.type === "expect_hidden"
      ? ["selector", "text"]
      : step.type === "expect_url"
        ? ["contains", "pattern"]
        : null;
  // Пара «не больше одного из двух» (оба опциональны) — для expect_attribute.
  const atMostOneXor: [string, string] | null =
    step.type === "expect_attribute" ? ["equals", "contains"] : null;
  const inXor = (name: string): boolean =>
    (exactlyOneXor?.includes(name) ?? false) ||
    (atMostOneXor?.includes(name) ?? false);

  // Обязательные параметры (кроме тех, что участвуют в XOR — их проверяем ниже).
  for (const p of template.params) {
    if (inXor(p.name)) continue;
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
    } else if (isBooleanParam(p)) {
      // Булево всегда «заполнено» (дефолт false — тоже валидное значение).
      continue;
    } else if (readStringField(step, p.name).trim() === "") {
      errors.push(`Заполни поле «${p.name}».`);
    }
  }

  // JSON-параметры (например expectEquals шага eval_js, задача #40) — пустая
  // строка ок для необязательных (уже покрыто циклом выше для обязательных),
  // но НЕВАЛИДНЫЙ JSON — ошибка независимо от required, проверяем отдельно.
  for (const p of template.params) {
    if (!isJsonParam(p)) continue;
    const raw = readStringField(step, p.name);
    if (raw.trim() !== "" && !isValidJsonField(raw)) {
      errors.push(`Поле «${p.name}» — невалидный JSON.`);
    }
  }

  // Взаимоисключающие поля — нужен ровно один из пары.
  if (exactlyOneXor) {
    const [a, b] = exactlyOneXor;
    const hasA = readStringField(step, a).trim() !== "";
    const hasB = readStringField(step, b).trim() !== "";
    if (hasA === hasB) {
      errors.push(`Укажи ровно одно: либо ${a}, либо ${b}.`);
    }
  }

  // «Не больше одного из двух» (оба опциональны, но вместе нельзя).
  if (atMostOneXor) {
    const [a, b] = atMostOneXor;
    const hasA = readStringField(step, a).trim() !== "";
    const hasB = readStringField(step, b).trim() !== "";
    if (hasA && hasB) {
      errors.push(`Укажи не больше одного: либо ${a}, либо ${b}.`);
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
      } else if (isBooleanParam(p)) {
        // Необязательный false ⇔ «не задано» — не шлём шум в каждом шаге;
        // обязательный булев параметр (пока таких нет в шаблонах) шлём всегда.
        const b = raw === true;
        if (b || p.required) out[p.name] = b;
      } else if (isJsonParam(p)) {
        // Текст textarea парсим в реальный JSON. Невалидный JSON сюда дойти не
        // должен (форма блокирует сохранение через validateDraftStep), но на
        // всякий случай — молча пропускаем поле, а не роняем весь normalize.
        const s = typeof raw === "string" ? raw.trim() : "";
        if (s !== "") {
          try {
            out[p.name] = JSON.parse(s);
          } catch {
            // невалидный JSON — поле не шлём (см. докстринг выше).
          }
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
    case "select_model":
      return `Выбрать модель ${q(s("model"))}`;
    case "expect_download":
      return `Проверить: скачан файл ${s("extension") || "—"}`;
    case "expect_single_window":
      return "Проверить: открыто одно окно";
    case "visual_check":
      return `Визуальная проверка ${q(s("name"))}`;
    case "expect_not_frozen":
      return `Проверить: экран не завис (${s("seconds") || "2"} с)`;
    case "reload_page":
      return "Перезагрузить страницу";
    case "press_key":
      return `Нажать клавишу ${s("key") || "—"}`;
    case "expect_url":
      return `Проверить URL: ${s("contains") ? q(s("contains")) : `regex ${s("pattern") || "—"}`}`;
    case "expect_hidden":
      return `Проверить: скрыт ${s("name") || s("text") || s("selector") || "элемент"}`;
    case "expect_count":
      return `Проверить количество ${s("selector") || "—"}: ${s("comparison") || "eq"} ${s("count") || "?"}`;
    case "expect_attribute":
      return `Проверить атрибут ${s("attribute") || "—"} у ${s("selector") || "элемента"}`;
    case "rename_chat":
      return `Переименовать чат в ${q(s("title"))}`;
    case "delete_chat":
      return "Удалить текущий чат";
    case "regenerate":
      return "Перегенерировать ответ";
    case "reply_message":
      return `Ответить на сообщение: ${q(s("message"))}`;
    case "delete_message":
      return "Удалить сообщение";
    case "create_agent":
      return `Создать агента ${q(s("name"))}`;
    case "delete_agent":
      return `Удалить агента ${q(s("name"))}`;
    case "upload_file":
      return `Приложить файл ${s("fileName") ? q(s("fileName")) : "по умолчанию"}`;
    case "eval_js":
      return s("label")
        ? q(s("label"))
        : `Выполнить JS: ${q(s("expression"), 40)}`;
    default:
      return stepTypeLabel(step.type);
  }
}

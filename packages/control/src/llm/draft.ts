/**
 * LLM-черновик сценария: русский текст намерения → массив шаблонных шагов.
 *
 * Строгий режим: temperature 0, промпт с белым списком шагов и их параметрами,
 * «верни только JSON steps[]». Ответ валидируется общей схемой `StepsSchema`
 * (@qa/catalog) — модель не может протащить шаг вне белого списка. При невалидном
 * JSON/схеме — один ретрай с явным указанием ошибки, затем осмысленный провал.
 */

import { StepsSchema, stepsSchemaForPacks } from "@qa/catalog";
import type { Step } from "@qa/catalog";
import type { LlmClient } from "./client.js";
import { LlmError } from "./client.js";
import { allStepTemplates, EVAL_JS_GUIDANCE } from "./stepVocabulary.js";

/** Результат генерации черновика. */
export interface DraftResult {
  steps: Step[];
  warnings: string[];
}

/** Ошибка генерации черновика (невалидный ответ LLM после ретрая). */
export class DraftError extends Error {}

/**
 * Строит текстовое описание белого списка шагов для промпта.
 *
 * Экспортирована — переиспользуется агентным tool-loop'ом (`agentLoop.ts`) и
 * для системного промпта, и для ответа тула `inspect{kind:"steps"}`, чтобы не
 * дублировать список шаблонов. Источник — {@link allStepTemplates} (каталог
 * `@qa/catalog` + доп. шаблоны control-plane, сейчас — `eval_js`, задача #40).
 */
export function stepsReference(
  packRefs?: Array<{ id: string; version?: string }>,
): string {
  return allStepTemplates(packRefs)
    .map((tpl) => {
      const params =
        tpl.params.length === 0
          ? "    (без параметров)"
          : tpl.params
              .map(
                (p) =>
                  `    - ${p.name} (${p.type}${p.required ? ", обязательный" : ", опциональный"}): ${p.description}`,
              )
              .join("\n");
      return `- ${tpl.type}: ${tpl.description}\n${params}`;
    })
    .join("\n");
}

/** Системный промпт: роль, белый список, требования к формату. */
function systemPrompt(
  packRefs?: Array<{ id: string; version?: string }>,
): string {
  const hasChatDsl = allStepTemplates(packRefs).some(
    (template) => template.type === "chat_ask",
  );
  return [
    "Ты — конструктор автотестов веб-приложения. По описанию на русском языке",
    "составь последовательность шагов теста СТРОГО из белого списка ниже.",
    "Запрещено выдумывать типы шагов и параметры — только перечисленные.",
    "",
    "Доступные шаги (type и параметры):",
    stepsReference(packRefs),
    "",
    EVAL_JS_GUIDANCE,
    "",
    "Требования к ответу:",
    "- Верни ТОЛЬКО JSON-массив шагов (steps[]), без пояснений и markdown-обёрток.",
    '- Каждый элемент: объект с полем "type" и его параметрами.',
    ...(hasChatDsl
      ? [
          "- Для проверки ответа бота используй пару chat_ask + chat_expect_reply.",
          "- Поле ввода сообщения чата НЕ проверяй отдельным element_visible с",
          "  селектором input/textarea — шаг chat_ask сам находит и проверяет его.",
        ]
      : []),
    "- В element_visible предпочитай параметр text (видимая надпись), а не",
    "  общие CSS-селекторы вроде input/div — они цепляются не за то.",
    "- Первым шагом обычно open_page с нужным путём (например /chat).",
    "- Не более 12 шагов.",
    "",
    "Если описание НЕ похоже на сценарий проверки веб-приложения (приветствие,",
    "болтовня, вопрос не о тестировании) — вместо массива верни ТОЛЬКО объект",
    '{"not_a_test": "короткое объяснение по-русски, чего не хватает в описании"}.',
  ].join("\n");
}

/**
 * Извлекает JSON-массив из ответа модели (снимает markdown-обёртки/прозу).
 *
 * @param text Сырой ответ LLM.
 * @returns Разобранный JSON (unknown) или бросает при отсутствии массива.
 */
function extractJsonArray(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new SyntaxError("в ответе нет JSON-массива");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * Ищет в ответе модели маркер отказа `{"not_a_test": "…"}`.
 *
 * @param text Сырой ответ LLM.
 * @returns Текст объяснения или null, если маркера нет.
 */
function extractNotATest(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const obj: unknown = JSON.parse(candidate.slice(start, end + 1));
    if (
      typeof obj === "object" &&
      obj !== null &&
      "not_a_test" in obj &&
      typeof (obj as { not_a_test: unknown }).not_a_test === "string"
    ) {
      return (obj as { not_a_test: string }).not_a_test;
    }
  } catch {
    /* не JSON-объект — обычный путь разбора массива */
  }
  return null;
}

/**
 * Компактно форматирует ошибки zod для ретрай-подсказки.
 *
 * Экспортирована — переиспользуется агентным tool-loop'ом (`agentLoop.ts`)
 * для того же формата диагностики (невалидные шаги в `dry_run`/`done`).
 */
export function formatIssues(err: import("zod").ZodError): string {
  return err.issues
    .map((i) => `${i.path.join(".") || "(корень)"}: ${i.message}`)
    .join("; ");
}

/** Системный промпт для правки существующего сценария по инструкции. */
function editSystemPrompt(
  packRefs?: Array<{ id: string; version?: string }>,
): string {
  const hasChatDsl = allStepTemplates(packRefs).some(
    (template) => template.type === "chat_ask",
  );
  return [
    "Ты — редактор автотестов веб-приложения. Тебе дан ТЕКУЩИЙ сценарий",
    "(JSON-массив шагов) и инструкция на русском языке, что в нём изменить.",
    "Примени инструкцию и верни ОБНОВЛЁННЫЙ ПОЛНЫЙ массив шагов целиком —",
    "не только изменённую часть. Шаги — СТРОГО из белого списка ниже.",
    "Запрещено выдумывать типы шагов и параметры — только перечисленные.",
    "",
    "Доступные шаги (type и параметры):",
    stepsReference(packRefs),
    "",
    EVAL_JS_GUIDANCE,
    "",
    "Требования к ответу:",
    "- Верни ТОЛЬКО JSON-массив шагов (steps[]), без пояснений и markdown-обёрток.",
    '- Каждый элемент: объект с полем "type" и его параметрами.',
    "- Шаги, которых инструкция не касается, оставь как есть (в исходном порядке).",
    ...(hasChatDsl
      ? [
          "- Для проверки ответа бота используй пару chat_ask + chat_expect_reply.",
          "- Поле ввода сообщения чата НЕ проверяй отдельным element_visible с",
          "  селектором input/textarea — шаг chat_ask сам находит и проверяет его.",
        ]
      : []),
    "- В element_visible предпочитай параметр text (видимая надпись), а не",
    "  общие CSS-селекторы вроде input/div — они цепляются не за то.",
    "- Не более 12 шагов.",
  ].join("\n");
}

/**
 * Правит существующий сценарий по инструкции на русском языке.
 *
 * По образцу `draftScenario`: тот же белый список шагов, та же валидация
 * `StepsSchema` и один ретрай при невалидном ответе. Отличие — вместо
 * генерации с нуля модель получает текущие шаги (JSON) и должна вернуть
 * ПОЛНЫЙ обновлённый массив с применённой правкой.
 *
 * @param llm          LLM-клиент (реальный или fake в тестах).
 * @param currentSteps Текущие шаги сценария (до правки).
 * @param instruction  Инструкция на русском, что изменить.
 * @param opts         Опции (pro-модель, таймаут).
 * @returns Валидные обновлённые шаги + предупреждения.
 * @throws DraftError, если после ретрая ответ невалиден.
 * @throws LlmError, если LLM недоступен (сеть/HTTP/таймаут).
 */
export async function editScenario(
  llm: LlmClient,
  currentSteps: Step[],
  instruction: string,
  opts: {
    pro?: boolean;
    timeoutMs?: number;
    packRefs?: Array<{ id: string; version?: string }>;
  } = {},
): Promise<DraftResult> {
  const warnings: string[] = [];
  const userContent = [
    "Текущие шаги (JSON):",
    JSON.stringify(currentSteps),
    "",
    "Инструкция по правке:",
    instruction,
  ].join("\n");
  const messages = [{ role: "user" as const, content: userContent }];

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm.complete({
      instructions: editSystemPrompt(opts.packRefs),
      messages:
        attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user" as const,
                content: `Предыдущий ответ невалиден: ${lastError}. Верни ТОЛЬКО корректный JSON-массив шагов из белого списка.`,
              },
            ],
      temperature: 0,
      pro: opts.pro,
      timeoutMs: opts.timeoutMs,
    });

    let raw: unknown;
    try {
      raw = extractJsonArray(reply);
    } catch (err) {
      lastError = `не удалось разобрать JSON (${(err as Error).message})`;
      continue;
    }

    const parsed = (
      opts.packRefs ? stepsSchemaForPacks(opts.packRefs) : StepsSchema
    ).safeParse(raw);
    if (parsed.success) {
      if (attempt > 0) warnings.push("правка получена со второй попытки");
      return { steps: parsed.data, warnings };
    }
    lastError = formatIssues(parsed.error);
  }

  throw new DraftError(
    `LLM не вернул валидные шаги после ретрая: ${lastError}`,
  );
}

/**
 * Генерирует черновик шагов по описанию.
 *
 * @param llm         LLM-клиент (реальный или fake в тестах).
 * @param description Описание намерения на русском.
 * @param opts        Опции (pro-модель, таймаут).
 * @returns Валидные шаги + предупреждения.
 * @throws DraftError, если после ретрая ответ невалиден.
 * @throws LlmError, если LLM недоступен (сеть/HTTP/таймаут).
 */
export async function draftScenario(
  llm: LlmClient,
  description: string,
  opts: {
    pro?: boolean;
    timeoutMs?: number;
    packRefs?: Array<{ id: string; version?: string }>;
  } = {},
): Promise<DraftResult> {
  const warnings: string[] = [];
  const messages = [{ role: "user" as const, content: description }];

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm.complete({
      instructions: systemPrompt(opts.packRefs),
      messages:
        attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user" as const,
                content: `Предыдущий ответ невалиден: ${lastError}. Верни ТОЛЬКО корректный JSON-массив шагов из белого списка.`,
              },
            ],
      temperature: 0,
      pro: opts.pro,
      timeoutMs: opts.timeoutMs,
    });

    // Модель распознала не-тестовое описание («Привет.» и т.п.) — это не сбой
    // формата, а осмысленный отказ: отдаём человеку понятное объяснение сразу,
    // без ретрая.
    const refusal = extractNotATest(reply);
    if (refusal !== null) {
      throw new DraftError(
        `Описание не похоже на сценарий теста: ${refusal} ` +
          "Опиши, что открыть, что сделать и что проверить — например: " +
          "«Открой чат гостем, спроси у бота 2+2 и дождись ответа».",
      );
    }

    let raw: unknown;
    try {
      raw = extractJsonArray(reply);
    } catch (err) {
      lastError = `не удалось разобрать JSON (${(err as Error).message})`;
      continue;
    }

    const parsed = (
      opts.packRefs ? stepsSchemaForPacks(opts.packRefs) : StepsSchema
    ).safeParse(raw);
    if (parsed.success) {
      if (attempt > 0) warnings.push("черновик получен со второй попытки");
      return { steps: parsed.data, warnings };
    }
    lastError = formatIssues(parsed.error);
  }

  throw new DraftError(
    `LLM не вернул валидные шаги после ретрая: ${lastError}`,
  );
}

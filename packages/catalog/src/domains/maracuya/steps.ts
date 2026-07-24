/**
 * maracuya-доменные шаги (чат/агенты) — не ядро; при добавлении другого
 * продукта — свой domain-пакет.
 *
 * Ядро DSL (`../../steps.ts`) остаётся generic (годится для шагов любого
 * сайта: открыть страницу, кликнуть, проверить текст и т.п.). Шаги в этом
 * файле завязаны на конкретный продукт maracuya (чат/агенты) и его
 * page-object слой e2e (Sidebar, MessageList, AgentsPanel) — исполнители
 * в `packages/e2e/src/templates/registry.ts`.
 *
 * Публичный контракт (`type` значений, форма схем, тексты `describeStep`,
 * параметры `STEP_TEMPLATES`) НЕ меняется переносом — ядро (`../../steps.ts`)
 * импортирует экспорты отсюда и композирует их в исходный публичный API
 * один в один (см. комментарий в начале `../../steps.ts`).
 */

import { z } from "zod";
import type { StepParamDoc, StepTemplateDoc } from "../../steps.js";

/**
 * Непустая строка после trim (частый параметр шага). Локальная копия
 * одноимённого примитива из `../../steps.ts` — НЕ импортируется оттуда
 * намеренно, чтобы не создавать циклическую runtime-зависимость
 * core → domain → core (ядро импортирует схемы из этого файла).
 */
const nonEmpty = z.string().trim().min(1);

/**
 * Опциональный per-step таймаут в миллисекундах — см. подробное описание
 * у одноимённой константы в `../../steps.ts`. Локальная копия по той же
 * причине, что и `nonEmpty` выше.
 */
const timeoutMs = z.number().int().positive().max(600_000).optional();

/** Шаг `chat_ask` — отправить сообщение в чат гостя. */
export const ChatAskStepSchema = z.object({
  type: z.literal("chat_ask"),
  message: nonEmpty,
});

/**
 * Шаг `chat_expect_reply` — дождаться непустого ответа ассистента. Опционально:
 * ответ содержит хотя бы одну из подстрок `containsAny` и/или имеет длину не
 * меньше `minLength`.
 */
export const ChatExpectReplyStepSchema = z.object({
  type: z.literal("chat_expect_reply"),
  containsAny: z.array(nonEmpty).min(1).optional(),
  minLength: z.number().int().positive().max(100_000).optional(),
  timeoutMs,
});

/**
 * Шаг `select_model` — выбрать модель/агента в переключателе чата (например
 * «Pro» или «Air»). `model` — видимое название опции в диалоге «Change chat
 * agent» (см. `ModelSwitcher`); соответствие названия конкретному боту/агенту
 * целиком на стороне фронта, шаг лишь передаёт текст.
 */
export const SelectModelStepSchema = z.object({
  type: z.literal("select_model"),
  model: nonEmpty,
});

/**
 * Шаг `rename_chat` — переименовать ТЕКУЩИЙ открытый чат в `title` через его
 * контекстное меню (см. `Sidebar.startRenameActiveChat`). Требует логина и
 * созданного чата.
 */
export const RenameChatStepSchema = z.object({
  type: z.literal("rename_chat"),
  title: nonEmpty,
});

/**
 * Шаг `delete_chat` — удалить ТЕКУЩИЙ открытый чат через контекстное меню и
 * подтверждение (см. `Sidebar`). Требует логина. Параметров нет.
 */
export const DeleteChatStepSchema = z.object({
  type: z.literal("delete_chat"),
});

/**
 * Шаг `regenerate` — перегенерировать последний ответ ассистента (кнопка
 * «Перегенерировать» на сообщении). Требует логина и уже полученного ответа.
 */
export const RegenerateStepSchema = z.object({
  type: z.literal("regenerate"),
});

/**
 * Шаг `reply_message` — ответить (цитатой) на последний ответ ассистента и
 * отправить сообщение `message` (кнопка «Ответить» → композер). Требует логина.
 */
export const ReplyMessageStepSchema = z.object({
  type: z.literal("reply_message"),
  message: nonEmpty,
});

/**
 * Шаг `delete_message` — удалить последнее сообщение (ответ ассистента) через
 * меню «Ещё» → «Удалить» + подтверждение. Требует логина. Параметров нет.
 */
export const DeleteMessageStepSchema = z.object({
  type: z.literal("delete_message"),
});

/**
 * Шаг `create_agent` — создать приватного агента с именем `name` и системным
 * промптом `prompt` (опционально модель `model`). См. `AgentsPanel`. Требует логина.
 */
export const CreateAgentStepSchema = z.object({
  type: z.literal("create_agent"),
  name: nonEmpty,
  prompt: nonEmpty,
  model: nonEmpty.optional(),
});

/**
 * Шаг `delete_agent` — удалить агента по имени `name` (см. `AgentsPanel`).
 * Требует логина.
 */
export const DeleteAgentStepSchema = z.object({
  type: z.literal("delete_agent"),
  name: nonEmpty,
});

/**
 * Кортеж доменных схем шагов (maracuya-чат/агенты) в порядке их описания
 * выше. Ядро (`../../steps.ts`) конкатенирует этот кортеж к своим core-схемам
 * при построении общего `StepsSchema` (`discriminatedUnion`).
 */
export const MARACUYA_STEP_SCHEMAS = [
  ChatAskStepSchema,
  ChatExpectReplyStepSchema,
  SelectModelStepSchema,
  RenameChatStepSchema,
  DeleteChatStepSchema,
  RegenerateStepSchema,
  ReplyMessageStepSchema,
  DeleteMessageStepSchema,
  CreateAgentStepSchema,
  DeleteAgentStepSchema,
] as const;

/**
 * Локальный дискриминированный union домена — используется ТОЛЬКО для вывода
 * типа {@link MaracuyaStep} (не участвует в валидации публичного API: ядро
 * строит собственный составной `StepSchema` из `MARACUYA_STEP_SCHEMAS`).
 */
const MaracuyaStepUnionSchema = z.discriminatedUnion(
  "type",
  MARACUYA_STEP_SCHEMAS,
);

/** Тип одного доменного (maracuya-чат/агенты) шага. */
export type MaracuyaStep = z.infer<typeof MaracuyaStepUnionSchema>;

/**
 * Общий параметр `timeoutMs` для шаблонов доменных шагов с ожиданием.
 * Локальная копия одноимённой doc-константы из `../../steps.ts` (см.
 * комментарий у `nonEmpty` выше — то же обоснование дублирования).
 */
const TIMEOUT_MS_PARAM: StepParamDoc = {
  name: "timeoutMs",
  type: "number",
  required: false,
  description:
    "Таймаут ожидания в миллисекундах; по умолчанию — из конфигурации окружения.",
};

/**
 * Доменные записи каталога шаблонов шагов (русские описания для веб-панели
 * конструктора сценариев и промпта LLM-черновика). Ядро конкатенирует этот
 * список к своим core-записям в публичном `STEP_TEMPLATES`.
 */
export const MARACUYA_STEP_TEMPLATES: readonly StepTemplateDoc[] = [
  {
    type: "chat_ask",
    description: "Отправить сообщение в чат гостя.",
    params: [
      {
        name: "message",
        type: "string",
        required: true,
        description: "Текст сообщения боту.",
      },
    ],
  },
  {
    type: "chat_expect_reply",
    description: "Дождаться непустого ответа ассистента в чате.",
    params: [
      {
        name: "containsAny",
        type: "string[]",
        required: false,
        description: "Ответ должен содержать хотя бы одну из этих подстрок.",
      },
      {
        name: "minLength",
        type: "number",
        required: false,
        description: "Минимальная длина ответа в символах.",
      },
      TIMEOUT_MS_PARAM,
    ],
  },
  {
    type: "select_model",
    description: "Выбрать модель/агента в переключателе чата.",
    params: [
      {
        name: "model",
        type: "string",
        required: true,
        description:
          "Видимое название модели/агента, например «Pro» или «Air».",
      },
    ],
  },
  {
    type: "rename_chat",
    description:
      "Переименовать текущий открытый чат (требует логина и созданного чата).",
    params: [
      {
        name: "title",
        type: "string",
        required: true,
        description: "Новое название чата.",
      },
    ],
  },
  {
    type: "delete_chat",
    description:
      "Удалить текущий открытый чат с подтверждением (требует логина).",
    params: [],
  },
  {
    type: "regenerate",
    description:
      "Перегенерировать последний ответ ассистента (требует логина и ответа в чате).",
    params: [],
  },
  {
    type: "reply_message",
    description:
      "Ответить цитатой на последний ответ ассистента и отправить сообщение (требует логина).",
    params: [
      {
        name: "message",
        type: "string",
        required: true,
        description: "Текст ответа-цитаты.",
      },
    ],
  },
  {
    type: "delete_message",
    description:
      "Удалить последнее сообщение (ответ ассистента) с подтверждением (требует логина).",
    params: [],
  },
  {
    type: "create_agent",
    description: "Создать приватного агента с промптом (требует логина).",
    params: [
      {
        name: "name",
        type: "string",
        required: true,
        description: "Имя агента.",
      },
      {
        name: "prompt",
        type: "string",
        required: true,
        description: "Системный промпт агента.",
      },
      {
        name: "model",
        type: "string",
        required: false,
        description: "Видимое название модели агента (опционально).",
      },
    ],
  },
  {
    type: "delete_agent",
    description: "Удалить агента по имени (требует логина).",
    params: [
      {
        name: "name",
        type: "string",
        required: true,
        description: "Имя агента для удаления.",
      },
    ],
  },
];

/**
 * Короткое человекочитаемое описание одного доменного шага (для `test.step()`
 * и UI). Вызывается из `describeStep` ядра (`../../steps.ts`) для type из
 * доменного набора; сама по себе не экспортируется в публичный API пакета.
 *
 * @param step Валидный доменный (maracuya-чат/агенты) шаг.
 * @returns Строка вида «select_model: Pro» / «delete_chat: удалить текущий чат».
 */
export function describeMaracuyaStep(step: MaracuyaStep): string {
  switch (step.type) {
    case "chat_ask":
      return `chat_ask: «${step.message.slice(0, 40)}»`;
    case "chat_expect_reply":
      return "chat_expect_reply: непустой ответ ассистента";
    case "select_model":
      return `select_model: ${step.model}`;
    case "rename_chat":
      return `rename_chat: «${step.title}»`;
    case "delete_chat":
      return "delete_chat: удалить текущий чат";
    case "regenerate":
      return "regenerate: перегенерировать ответ";
    case "reply_message":
      return `reply_message: «${step.message.slice(0, 40)}»`;
    case "delete_message":
      return "delete_message: удалить сообщение";
    case "create_agent":
      return `create_agent: «${step.name}»`;
    case "delete_agent":
      return `delete_agent: «${step.name}»`;
    default: {
      // Исчерпывающая проверка: при добавлении доменного шага TS подсветит
      // недостающий case.
      const exhaustive: never = step;
      return String(exhaustive);
    }
  }
}

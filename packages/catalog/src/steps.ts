/**
 * Реестр шаблонов шагов кастомных сценариев («создание тестов без кода»).
 *
 * ЕДИНСТВЕННЫЙ источник истины о форме шагов. Живёт в `@qa/catalog`, потому что
 * пакет уже в зависимостях и control-plane (валидация CRUD, LLM-черновик), и
 * e2e-workspace (generic-спека, которая исполняет шаги). Дублировать схемы в двух
 * пакетах нельзя — они разъедутся.
 *
 * Безопасность: это БЕЛЫЙ СПИСОК параметризованных шагов. Произвольный код из БД
 * никогда не исполняется — раннер маппит `type` на заранее написанный executor
 * (см. `packages/e2e/src/templates/registry.ts`).
 */

import { z } from "zod";

/** Непустая строка после trim (частый параметр шага). */
const nonEmpty = z.string().trim().min(1);

/**
 * Шаг `open_page` — открыть страницу относительно baseURL целевого окружения.
 * `path` — путь вида `/chat` (ведущий слэш желателен, но не обязателен).
 */
export const OpenPageStepSchema = z.object({
  type: z.literal("open_page"),
  path: nonEmpty,
});

/**
 * Шаг `element_visible` — убедиться, что элемент (по CSS-селектору) или текст
 * виден на странице. Нужен ровно один из `selector` | `text` (проверяется на
 * уровне StepSchema.superRefine — discriminatedUnion не принимает .refine).
 */
export const ElementVisibleStepSchema = z.object({
  type: z.literal("element_visible"),
  selector: nonEmpty.optional(),
  text: nonEmpty.optional(),
  name: nonEmpty,
});

/**
 * Шаг `click` — кликнуть по элементу (CSS-селектор) или по видимому тексту.
 * Нужен ровно один из `selector` | `text` (проверяется в StepSchema.superRefine).
 */
export const ClickStepSchema = z.object({
  type: z.literal("click"),
  selector: nonEmpty.optional(),
  text: nonEmpty.optional(),
  name: nonEmpty,
});

/** Шаг `fill` — вписать значение в поле по CSS-селектору. */
export const FillStepSchema = z.object({
  type: z.literal("fill"),
  selector: nonEmpty,
  value: z.string(),
  name: nonEmpty,
});

/**
 * Шаг `expect_text` — на странице (или в элементе по `selector`) присутствует
 * подстрока `contains`.
 */
export const ExpectTextStepSchema = z.object({
  type: z.literal("expect_text"),
  selector: nonEmpty.optional(),
  contains: nonEmpty,
});

/**
 * Шаг `expect_no_errors` — за время сценария не было ошибок консоли/`pageerror`.
 * Параметров нет.
 */
export const ExpectNoErrorsStepSchema = z.object({
  type: z.literal("expect_no_errors"),
});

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
});

/** Шаг `wait` — пауза в секундах (не больше 10, чтобы не растягивать прогон). */
export const WaitStepSchema = z.object({
  type: z.literal("wait"),
  seconds: z.number().positive().max(10),
});

/** Дискриминированное объединение допустимых шагов (без cross-field проверок). */
const StepUnionSchema = z.discriminatedUnion("type", [
  OpenPageStepSchema,
  ElementVisibleStepSchema,
  ClickStepSchema,
  FillStepSchema,
  ExpectTextStepSchema,
  ExpectNoErrorsStepSchema,
  ChatAskStepSchema,
  ChatExpectReplyStepSchema,
  WaitStepSchema,
]);

/**
 * Полная схема одного шага: дискриминированное объединение + проверка
 * взаимоисключающих `selector`/`text` для шагов, где допустимы оба поля.
 */
export const StepSchema = StepUnionSchema.superRefine((step, ctx) => {
  if (step.type === "element_visible" || step.type === "click") {
    if (Boolean(step.selector) === Boolean(step.text)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "нужен ровно один из selector | text",
      });
    }
  }
});

/** Непустой список шагов сценария. */
export const StepsSchema = z.array(StepSchema).min(1, {
  message: "сценарий должен содержать хотя бы один шаг",
});

/** Тип одного шага сценария. */
export type Step = z.infer<typeof StepSchema>;
/** Тип шага по имени (для узких executor-ов). */
export type StepOfType<T extends Step["type"]> = Extract<Step, { type: T }>;
/** Известные имена шагов. */
export type StepType = Step["type"];

/** Описание одного параметра шаблона шага (для UI и промпта LLM). */
export interface StepParamDoc {
  name: string;
  /** Тип параметра в человекочитаемой форме (string, number, string[]). */
  type: string;
  required: boolean;
  description: string;
}

/** Метаданные шаблона шага: имя, русское описание, параметры. */
export interface StepTemplateDoc {
  type: StepType;
  description: string;
  params: StepParamDoc[];
}

/**
 * Каталог шаблонов шагов с русскими описаниями. Используется:
 *   - веб-панелью (конструктор сценариев без кода);
 *   - промптом LLM-черновика (описание допустимых шагов и их параметров).
 */
export const STEP_TEMPLATES: readonly StepTemplateDoc[] = [
  {
    type: "open_page",
    description: "Открыть страницу приложения по пути относительно окружения.",
    params: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "Путь страницы, например «/chat» или «/».",
      },
    ],
  },
  {
    type: "element_visible",
    description: "Проверить, что элемент или текст виден на странице.",
    params: [
      {
        name: "selector",
        type: "string",
        required: false,
        description: "CSS-селектор элемента (взаимоисключающе с text).",
      },
      {
        name: "text",
        type: "string",
        required: false,
        description: "Видимый текст на странице (взаимоисключающе с selector).",
      },
      {
        name: "name",
        type: "string",
        required: true,
        description: "Человекочитаемое имя проверки (для отчёта).",
      },
    ],
  },
  {
    type: "click",
    description: "Кликнуть по элементу (по селектору) или по видимому тексту.",
    params: [
      {
        name: "selector",
        type: "string",
        required: false,
        description: "CSS-селектор (взаимоисключающе с text).",
      },
      {
        name: "text",
        type: "string",
        required: false,
        description:
          "Видимый текст кликаемого элемента (взаимоисключающе с selector).",
      },
      {
        name: "name",
        type: "string",
        required: true,
        description: "Человекочитаемое имя действия (для отчёта).",
      },
    ],
  },
  {
    type: "fill",
    description: "Вписать значение в поле ввода по CSS-селектору.",
    params: [
      {
        name: "selector",
        type: "string",
        required: true,
        description: "CSS-селектор поля ввода.",
      },
      {
        name: "value",
        type: "string",
        required: true,
        description: "Текст, который нужно вписать.",
      },
      {
        name: "name",
        type: "string",
        required: true,
        description: "Человекочитаемое имя действия (для отчёта).",
      },
    ],
  },
  {
    type: "expect_text",
    description:
      "Проверить наличие подстроки на странице (или внутри элемента по selector).",
    params: [
      {
        name: "selector",
        type: "string",
        required: false,
        description:
          "CSS-селектор области поиска (по умолчанию — вся страница).",
      },
      {
        name: "contains",
        type: "string",
        required: true,
        description: "Подстрока, которая должна присутствовать.",
      },
    ],
  },
  {
    type: "expect_no_errors",
    description:
      "Проверить, что за время сценария не было ошибок консоли и pageerror.",
    params: [],
  },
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
    ],
  },
  {
    type: "wait",
    description: "Пауза заданной длительности (не больше 10 секунд).",
    params: [
      {
        name: "seconds",
        type: "number",
        required: true,
        description: "Длительность паузы в секундах (0 < seconds ≤ 10).",
      },
    ],
  },
];

/**
 * Короткое человекочитаемое описание конкретного шага (для `test.step()` и UI).
 *
 * @param step Валидный шаг сценария.
 * @returns Строка вида «click: Кнопка Войти» / «wait: 2s».
 */
export function describeStep(step: Step): string {
  switch (step.type) {
    case "open_page":
      return `open_page: ${step.path}`;
    case "element_visible":
      return `element_visible: ${step.name}`;
    case "click":
      return `click: ${step.name}`;
    case "fill":
      return `fill: ${step.name}`;
    case "expect_text":
      return `expect_text: содержит «${step.contains}»`;
    case "expect_no_errors":
      return "expect_no_errors: нет ошибок консоли/pageerror";
    case "chat_ask":
      return `chat_ask: «${step.message.slice(0, 40)}»`;
    case "chat_expect_reply":
      return "chat_expect_reply: непустой ответ ассистента";
    case "wait":
      return `wait: ${step.seconds}s`;
    default: {
      // Исчерпывающая проверка: при добавлении шага TS подсветит недостающий case.
      const exhaustive: never = step;
      return String(exhaustive);
    }
  }
}

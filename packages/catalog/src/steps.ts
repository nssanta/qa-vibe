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
 * Шаг `expect_download` — дождаться скачивания файла с расширением
 * `extension` (например «.xlsx») и проверить, что он не пустой: размер
 * строго больше `minSize` байт (по умолчанию 0). Шаг сам не кликает —
 * ожидается, что скачивание запускает предыдущий шаг сценария (обычно
 * `click`); см. исполнитель в `packages/e2e/src/templates/registry.ts`.
 */
export const ExpectDownloadStepSchema = z.object({
  type: z.literal("expect_download"),
  extension: nonEmpty,
  minSize: z.number().int().nonnegative().optional(),
});

/**
 * Шаг `expect_single_window` — проверить, что в контексте браузера открыта
 * ровно одна страница/вкладка (не появилось незапланированного попапа/окна).
 * Параметров нет.
 */
export const ExpectSingleWindowStepSchema = z.object({
  type: z.literal("expect_single_window"),
});

/**
 * Шаг `visual_check` — визуальная проверка страницы против эталона `name`.
 * Сам эталон и сравнение (diff-ratio) считает control-plane — e2e-исполнитель
 * только отправляет скриншот на его internal-эндпоинт. `maxDiffRatio` —
 * допустимая доля отличающихся пикселей (0..1), по умолчанию 0.05.
 */
export const VisualCheckStepSchema = z.object({
  type: z.literal("visual_check"),
  name: nonEmpty,
  maxDiffRatio: z.number().min(0).max(1).optional(),
});

/**
 * Шаг `expect_not_frozen` — детект «зависшего» экрана: снимает два скриншота
 * с паузой `seconds` (по умолчанию 2с) между ними и проверяет, что кадры
 * различаются. ОГРАНИЧЕНИЕ: это грубая эвристика (побайтовое сравнение
 * PNG-кадров целиком), а не семантическая проверка прогресса — применять
 * шаг ТОЛЬКО там, где страница ДОЛЖНА быть активна (идёт генерация/стрим);
 * на заведомо статичной странице шаг закономерно упадёт как «завис», хотя
 * реального зависания нет.
 */
export const ExpectNotFrozenStepSchema = z.object({
  type: z.literal("expect_not_frozen"),
  seconds: z.number().positive().max(10).optional(),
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
  SelectModelStepSchema,
  ExpectDownloadStepSchema,
  ExpectSingleWindowStepSchema,
  VisualCheckStepSchema,
  ExpectNotFrozenStepSchema,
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
    type: "expect_download",
    description:
      "Дождаться скачивания файла с заданным расширением и проверить, что он не пустой.",
    params: [
      {
        name: "extension",
        type: "string",
        required: true,
        description: "Ожидаемое расширение файла, например «.xlsx».",
      },
      {
        name: "minSize",
        type: "number",
        required: false,
        description: "Минимальный размер файла в байтах (по умолчанию > 0).",
      },
    ],
  },
  {
    type: "expect_single_window",
    description: "Проверить, что открыто ровно одно окно/вкладка страницы.",
    params: [],
  },
  {
    type: "visual_check",
    description:
      "Визуальная проверка страницы против эталона (сравнение — на control-plane).",
    params: [
      {
        name: "name",
        type: "string",
        required: true,
        description: "Имя эталона визуальной проверки.",
      },
      {
        name: "maxDiffRatio",
        type: "number",
        required: false,
        description:
          "Допустимая доля отличающихся пикселей 0..1 (по умолчанию 0.05).",
      },
    ],
  },
  {
    type: "expect_not_frozen",
    description:
      "Проверить, что экран не «завис»: два скриншота с паузой должны отличаться.",
    params: [
      {
        name: "seconds",
        type: "number",
        required: false,
        description: "Пауза между скриншотами в секундах (по умолчанию 2).",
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
    case "select_model":
      return `select_model: ${step.model}`;
    case "expect_download":
      return `expect_download: файл «${step.extension}»`;
    case "expect_single_window":
      return "expect_single_window: ровно одно окно";
    case "visual_check":
      return `visual_check: ${step.name}`;
    case "expect_not_frozen":
      return `expect_not_frozen: ${step.seconds ?? 2}s`;
    default: {
      // Исчерпывающая проверка: при добавлении шага TS подсветит недостающий case.
      const exhaustive: never = step;
      return String(exhaustive);
    }
  }
}

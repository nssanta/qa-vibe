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
 * Опциональный per-step таймаут в миллисекундах. Если задан — исполнитель
 * (`packages/e2e/src/templates/registry.ts`) использует его ВМЕСТО дефолта из
 * `config.timeouts`; если не задан — берётся дефолт окружения (историческое
 * значение). Верхняя граница 600000мс (10 мин) — защита от абсурдных бюджетов.
 * Per-scenario дефолты — следующий слой (пока не реализован).
 */
const timeoutMs = z.number().int().positive().max(600_000).optional();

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
  timeoutMs,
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
  timeoutMs,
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
  timeoutMs,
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
  timeoutMs,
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

// ─────────────────────────────────────────────────────────────────────────
// Ниже — расширенный набор шагов (generic UI + чат-домен + агенты + файл).
// Все они переиспользуют уже существующий page-object слой e2e (Sidebar,
// MessageList, AgentsPanel, AttachmentPicker) — исполнители в
// `packages/e2e/src/templates/registry.ts`. Схема здесь — единственный контракт.
// ─────────────────────────────────────────────────────────────────────────

/** Шаг `reload_page` — перезагрузить текущую страницу (проверка персистентности после F5). */
export const ReloadPageStepSchema = z.object({
  type: z.literal("reload_page"),
});

/**
 * Шаг `press_key` — нажать клавишу на клавиатуре. `key` — имя клавиши в нотации
 * Playwright: `Escape`, `Enter`, `Tab`, `ArrowDown`, комбинации через `+`
 * (`Control+A`). См. `page.keyboard.press`.
 */
export const PressKeyStepSchema = z.object({
  type: z.literal("press_key"),
  key: nonEmpty,
});

/**
 * Шаг `expect_url` — текущий URL страницы содержит подстроку `contains` ИЛИ
 * совпадает с регулярным выражением `pattern`. Нужен ровно один из двух
 * (проверяется в StepSchema.superRefine).
 */
export const ExpectUrlStepSchema = z.object({
  type: z.literal("expect_url"),
  contains: nonEmpty.optional(),
  pattern: nonEmpty.optional(),
  timeoutMs,
});

/**
 * Шаг `expect_hidden` — элемент (по CSS-селектору) или текст НЕ виден на странице
 * (негативная проверка). Нужен ровно один из `selector` | `text` (superRefine).
 */
export const ExpectHiddenStepSchema = z.object({
  type: z.literal("expect_hidden"),
  selector: nonEmpty.optional(),
  text: nonEmpty.optional(),
  name: nonEmpty,
  timeoutMs,
});

/**
 * Шаг `expect_count` — число элементов по CSS-селектору сравнивается с `count`.
 * `comparison`: `eq` (ровно, по умолчанию) | `gte` (не меньше) | `lte` (не больше).
 */
export const ExpectCountStepSchema = z.object({
  type: z.literal("expect_count"),
  selector: nonEmpty,
  count: z.number().int().nonnegative(),
  comparison: z.enum(["eq", "gte", "lte"]).optional(),
});

/**
 * Шаг `expect_attribute` — проверка атрибута элемента (по CSS-селектору).
 * `equals` — точное значение, `contains` — подстрока значения; если оба не
 * заданы — проверяется лишь наличие атрибута. `equals` и `contains` вместе
 * не допускаются (superRefine).
 */
export const ExpectAttributeStepSchema = z.object({
  type: z.literal("expect_attribute"),
  selector: nonEmpty,
  attribute: nonEmpty,
  equals: z.string().optional(),
  contains: nonEmpty.optional(),
  name: nonEmpty,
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
 * Шаг `upload_file` — приложить файл к сообщению в чате (см. `AttachmentPicker`).
 * `fileName` — имя одного из встроенных примеров-ассетов e2e (если не задан —
 * берётся ассет по умолчанию). Реальную загрузку файла с диска пользователя шаг
 * не делает — только заранее подготовленные фикстуры (белый список).
 */
export const UploadFileStepSchema = z.object({
  type: z.literal("upload_file"),
  fileName: nonEmpty.optional(),
});

/**
 * Шаг `login_email_code` — вход по одноразовому коду на почту через UI-форму
 * `/auth/login`: ввести email → отправить (форма шлёт код) → получить код
 * (стратегия codeRetrieval: mongo/hitl/env, см. e2e config) → ввести код →
 * дождаться `/chat`. `email` опционален (по умолчанию — тест-аккаунт из
 * конфигурации). Требует достижимого источника кода: на dev — Mongo; на
 * проде — HITL (оператор вводит код с почты).
 */
export const LoginEmailCodeStepSchema = z.object({
  type: z.literal("login_email_code"),
  email: nonEmpty.optional(),
});

/**
 * Шаг `logout` — выйти из аккаунта (`POST /users/logout` + сброс cookie) и
 * убедиться, что сессия сброшена (у гостя снова виден CTA «Войти»). Параметров нет.
 */
export const LogoutStepSchema = z.object({
  type: z.literal("logout"),
});

/**
 * Произвольное JSON-значение (для `expectEquals` шага `eval_js`): примитив,
 * массив или объект — рекурсивно. `undefined` не входит (это не JSON) —
 * ровно то, что может вернуть `page.evaluate` после сериализации.
 */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Zod-схема, соответствующая {@link JsonValue} (рекурсия через `z.lazy`). */
const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(JsonValueSchema),
  ]),
);

/**
 * Шаг `eval_js` — выполнить JS-выражение в КОНТЕКСТЕ СТРАНИЦЫ (как в консоли
 * браузера, F12) через `page.evaluate` и захватить результат. `expression`
 * должно возвращать JSON-сериализуемое значение (или ничего — тогда результат
 * `undefined`). `label` — человекочитаемая подпись шага для отчёта.
 *
 * Без `expectTruthy`/`expectEquals` шаг — action/probe: исполняется, результат
 * попадает в отчёт, и шаг проходит всегда (если сам JS не бросил исключение).
 * `expectTruthy` и `expectEquals` независимы и проверяются ОБА, если заданы
 * одновременно (см. исполнитель `packages/e2e/src/templates/registry.ts`).
 *
 * БЕЗОПАСНОСТЬ: это ЕДИНСТВЕННЫЙ шаг белого списка, исполняющий буквальный
 * JS-код автора сценария (агента/QA), а не параметризованное действие —
 * ответственность за содержимое `expression` на авторе. Результат может
 * содержать чувствительные данные страницы, поэтому исполнитель кладёт в
 * отчёт только усечённую (≤2000 симв.) строку — не предназначено для дампа
 * секретов целиком.
 */
export const EvalJsStepSchema = z.object({
  type: z.literal("eval_js"),
  expression: nonEmpty,
  label: nonEmpty.optional(),
  expectTruthy: z.boolean().optional(),
  expectEquals: JsonValueSchema.optional(),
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
  ReloadPageStepSchema,
  PressKeyStepSchema,
  ExpectUrlStepSchema,
  ExpectHiddenStepSchema,
  ExpectCountStepSchema,
  ExpectAttributeStepSchema,
  RenameChatStepSchema,
  DeleteChatStepSchema,
  RegenerateStepSchema,
  ReplyMessageStepSchema,
  DeleteMessageStepSchema,
  CreateAgentStepSchema,
  DeleteAgentStepSchema,
  UploadFileStepSchema,
  LoginEmailCodeStepSchema,
  LogoutStepSchema,
  EvalJsStepSchema,
]);

/**
 * Полная схема одного шага: дискриминированное объединение + проверка
 * взаимоисключающих `selector`/`text` для шагов, где допустимы оба поля.
 */
export const StepSchema = StepUnionSchema.superRefine((step, ctx) => {
  if (
    step.type === "element_visible" ||
    step.type === "click" ||
    step.type === "expect_hidden"
  ) {
    if (Boolean(step.selector) === Boolean(step.text)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "нужен ровно один из selector | text",
      });
    }
  }
  if (step.type === "expect_url") {
    if (Boolean(step.contains) === Boolean(step.pattern)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "нужен ровно один из contains | pattern",
      });
    }
  }
  if (step.type === "expect_attribute") {
    if (step.equals !== undefined && step.contains !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "укажите не больше одного из equals | contains",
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
/**
 * Общий параметр `timeoutMs` для шаблонов шагов с ожиданием: если задан —
 * переопределяет дефолтный таймаут окружения (config.timeouts) для этого шага.
 */
const TIMEOUT_MS_PARAM: StepParamDoc = {
  name: "timeoutMs",
  type: "number",
  required: false,
  description:
    "Таймаут ожидания в миллисекундах; по умолчанию — из конфигурации окружения.",
};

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
      TIMEOUT_MS_PARAM,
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
      TIMEOUT_MS_PARAM,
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
      TIMEOUT_MS_PARAM,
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
      TIMEOUT_MS_PARAM,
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
  {
    type: "reload_page",
    description:
      "Перезагрузить текущую страницу (F5) — проверка персистентности.",
    params: [],
  },
  {
    type: "press_key",
    description:
      "Нажать клавишу на клавиатуре (Escape, Enter, Tab, Control+A и т.п.).",
    params: [
      {
        name: "key",
        type: "string",
        required: true,
        description:
          "Имя клавиши в нотации Playwright, например «Escape» или «Enter».",
      },
    ],
  },
  {
    type: "expect_url",
    description:
      "Проверить текущий URL: содержит подстроку или совпадает с regex.",
    params: [
      {
        name: "contains",
        type: "string",
        required: false,
        description: "Подстрока в URL (взаимоисключающе с pattern).",
      },
      {
        name: "pattern",
        type: "string",
        required: false,
        description:
          "Регулярное выражение для URL (взаимоисключающе с contains).",
      },
      TIMEOUT_MS_PARAM,
    ],
  },
  {
    type: "expect_hidden",
    description: "Проверить, что элемент или текст НЕ виден на странице.",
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
        description: "Видимый текст (взаимоисключающе с selector).",
      },
      {
        name: "name",
        type: "string",
        required: true,
        description: "Человекочитаемое имя проверки (для отчёта).",
      },
      TIMEOUT_MS_PARAM,
    ],
  },
  {
    type: "expect_count",
    description: "Проверить количество элементов по CSS-селектору.",
    params: [
      {
        name: "selector",
        type: "string",
        required: true,
        description: "CSS-селектор считаемых элементов.",
      },
      {
        name: "count",
        type: "number",
        required: true,
        description: "Ожидаемое количество (целое ≥ 0).",
      },
      {
        name: "comparison",
        type: "string",
        required: false,
        description: "Сравнение: eq (ровно, по умолчанию) | gte | lte.",
      },
    ],
  },
  {
    type: "expect_attribute",
    description:
      "Проверить атрибут элемента (точное значение, подстрока или наличие).",
    params: [
      {
        name: "selector",
        type: "string",
        required: true,
        description: "CSS-селектор элемента.",
      },
      {
        name: "attribute",
        type: "string",
        required: true,
        description: "Имя атрибута, например «data-theme» или «aria-pressed».",
      },
      {
        name: "equals",
        type: "string",
        required: false,
        description: "Точное значение атрибута (взаимоисключающе с contains).",
      },
      {
        name: "contains",
        type: "string",
        required: false,
        description: "Подстрока значения атрибута (взаимоисключающе с equals).",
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
  {
    type: "upload_file",
    description:
      "Приложить встроенный файл-пример к сообщению в чате (требует логина).",
    params: [
      {
        name: "fileName",
        type: "string",
        required: false,
        description:
          "Имя встроенного ассета-примера (по умолчанию — файл по умолчанию).",
      },
    ],
  },
  {
    type: "login_email_code",
    description:
      "Войти по коду на почту через форму /auth/login (email → код → /chat).",
    params: [
      {
        name: "email",
        type: "string",
        required: false,
        description:
          "Email тест-аккаунта (по умолчанию — из конфигурации стенда).",
      },
    ],
  },
  {
    type: "logout",
    description: "Выйти из аккаунта и убедиться, что сессия сброшена.",
    params: [],
  },
  {
    type: "eval_js",
    description:
      "Выполнить JS-выражение в консоли страницы (как в F12) и захватить результат; опционально проверить его.",
    params: [
      {
        name: "expression",
        type: "string",
        required: true,
        description:
          "JS-выражение, исполняемое в контексте страницы (page.evaluate); должно возвращать JSON-сериализуемое значение или ничего.",
      },
      {
        name: "label",
        type: "string",
        required: false,
        description: "Человекочитаемая подпись шага для отчёта.",
      },
      {
        name: "expectTruthy",
        type: "boolean",
        required: false,
        description: "Шаг падает, если результат НЕ truthy.",
      },
      {
        name: "expectEquals",
        type: "json",
        required: false,
        description:
          "Шаг падает, если результат НЕ равен (глубоко, deepEqual) этому JSON-значению.",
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
    case "reload_page":
      return "reload_page: перезагрузка страницы";
    case "press_key":
      return `press_key: ${step.key}`;
    case "expect_url":
      return `expect_url: ${step.contains ? `содержит «${step.contains}»` : `regex ${step.pattern}`}`;
    case "expect_hidden":
      return `expect_hidden: ${step.name}`;
    case "expect_count":
      return `expect_count: ${step.selector} ${step.comparison ?? "eq"} ${step.count}`;
    case "expect_attribute":
      return `expect_attribute: ${step.name}`;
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
    case "upload_file":
      return `upload_file: ${step.fileName ?? "файл по умолчанию"}`;
    case "login_email_code":
      return `login_email_code: ${step.email ?? "тест-аккаунт"}`;
    case "logout":
      return "logout: выйти из аккаунта";
    case "eval_js":
      return `eval_js: ${step.label ?? step.expression.slice(0, 40)}`;
    default: {
      // Исчерпывающая проверка: при добавлении шага TS подсветит недостающий case.
      const exhaustive: never = step;
      return String(exhaustive);
    }
  }
}

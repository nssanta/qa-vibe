/**
 * Zod-схемы метаданных QA-сценариев и выведенные из них типы.
 *
 * Схемы — единственный источник истины о форме меты сценария. Их используют:
 *   - `defineScenario()` — для валидации и применения дефолтов в сайдкарах `*.meta.ts`;
 *   - сборщик каталога (`build.ts`) — для повторной валидации при сборке `catalog.json`;
 *   - потребители (Telegram-бот, веб-панель, LLM) — как контракт данных.
 */

import { z } from "zod";
import { StepSchema } from "./steps.js";

/**
 * Идентификатор сценария: строчные латинские буквы/цифры, сегменты разделяются
 * точкой или дефисом (kebab / dot-нотация). Пример: `web.chat-guest.smoke`.
 */
const idRegex = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/** Известные платформенные окружения. */
export const EnvNameSchema = z.enum(["local", "dev", "prod"]);

/** Политика прогона сценария в конкретном окружении. */
export const EnvActionSchema = z.enum(["full", "safe", "skip"]);

/**
 * Текстовая проверка. Может быть привязана к параметризованному шаблону
 * (например, переиспользуемому набору шагов с подстановкой `params`).
 */
export const CheckSchema = z.object({
  /** Стабильный id проверки внутри сценария (опционально, для трассировки). */
  id: z.string().min(1).optional(),
  /** Человекочитаемое описание того, что проверяется. */
  text: z.string().min(1),
  /** Опциональная привязка к именованному параметризованному шаблону. */
  template: z
    .object({
      name: z.string().min(1),
      params: z.record(z.unknown()),
    })
    .optional(),
});

/**
 * Спецификация human-in-the-loop шага: что и как запрашиваем у человека
 * (код из письма/SMS, подтверждение действия, ввод учётных данных).
 */
export const HitlSpecSchema = z.object({
  /** Разновидность HITL-взаимодействия. */
  kind: z.enum(["otp-email", "otp-sms", "confirm", "credential"]),
  /** Текст запроса, показываемый оператору. */
  prompt: z.string().min(1),
  /** Таймаут ожидания ответа оператора, мс (опционально). */
  timeoutMs: z.number().int().positive().optional(),
});

/**
 * LLM-проверка: рубрика, по которой модель оценивает результат сценария.
 * По умолчанию — advisory (`strict: false`): не роняет прогон, а лишь советует.
 */
export const LlmCheckSchema = z.object({
  /** Рубрика/критерий оценки для модели. */
  rubric: z.string().min(1),
  /** Явное имя модели-судьи (опционально; иначе берётся дефолт раннера). */
  model: z.string().min(1).optional(),
  /** true = провал LLM-проверки роняет сценарий; false (дефолт) = advisory. */
  strict: z.boolean().default(false),
});

/**
 * Мета одного тест-сценария. Собирается из сайдкаров `*.meta.ts` и ручного
 * чек-листа в единый `catalog.json`.
 */
export const ScenarioMetaSchema = z.object({
  /** Уникальный id сценария (kebab / dot-нотация). */
  id: z.string().regex(idRegex, {
    message:
      "id должен соответствовать ^[a-z0-9]+(?:[.-][a-z0-9]+)*$ (строчные латиница/цифры, разделители . или -)",
  }),
  /** Короткий заголовок сценария. */
  title: z.string().min(1),
  /** Подробное описание (опционально). */
  description: z.string().optional(),
  /** Тип исполнения: авто / полуавто (с HITL) / ручной. */
  kind: z.enum(["auto", "semi", "manual"]),
  /**
   * Наборы (suites), в которые входит сценарий. Известные: daily, smoke,
   * regression, hitl, manual — но допускаются произвольные значения.
   */
  suites: z.array(z.string().min(1)).min(1),
  /**
   * Целевые платформы. Для auto/semi — обычно из набора известных браузеров/
   * рантаймов; для manual допускаются произвольные строки (напр. 'ios-safari-real').
   */
  platforms: z.array(z.string().min(1)),
  /** Требуемые capabilities (напр. auth, chat, mongo-direct, credit-topup, llm). */
  requires: z.array(z.string().min(1)).default([]),
  /**
   * Политика прогона по окружениям. Дефолт: dev='full', prod='full'
   * (прод работает в полном режиме, как dev — по решению владельца).
   * Незаданные окружения трактуются потребителем по своему усмотрению.
   */
  envPolicy: z
    .record(EnvNameSchema, EnvActionSchema)
    .default({ dev: "full", prod: "full" }),
  /** Разрушающий ли сценарий (меняет/удаляет данные). Дефолт: false. */
  destructive: z.boolean().default(false),
  /** Имена сервисов платформы для выборки логов Loki. Дефолт: []. */
  relatedServices: z.array(z.string().min(1)).default([]),
  /** Список текстовых проверок (минимум одна). */
  checks: z.array(CheckSchema).min(1),
  /**
   * Опциональные машиночитаемые шаги сценария (белый список из `steps.ts`).
   * Если заданы — встроенный сценарий можно «форкнуть» в редактируемую
   * custom-копию в панели (см. `copyBuiltinScenario`). У большинства
   * встроенных тестов шагов нет (они — произвольный Playwright-код), и это
   * штатно: поле только для тех, что выразимы блоками.
   */
  steps: z.array(StepSchema).min(1).optional(),
  /** Опциональная HITL-спецификация (null трактуется как отсутствие). */
  hitl: HitlSpecSchema.nullable().optional(),
  /** Опциональные LLM-проверки. */
  llmChecks: z.array(LlmCheckSchema).optional(),
  /** Произвольные теги для фильтрации/группировки. */
  tags: z.array(z.string().min(1)).optional(),
});

/** Тип меты сценария (после применения дефолтов). */
export type ScenarioMeta = z.infer<typeof ScenarioMetaSchema>;
/** Тип входной меты сценария (до применения дефолтов). */
export type ScenarioMetaInput = z.input<typeof ScenarioMetaSchema>;
/** Тип текстовой проверки. */
export type Check = z.infer<typeof CheckSchema>;
/** Тип HITL-спецификации. */
export type HitlSpec = z.infer<typeof HitlSpecSchema>;
/** Тип LLM-проверки. */
export type LlmCheck = z.infer<typeof LlmCheckSchema>;
/** Имя окружения. */
export type EnvName = z.infer<typeof EnvNameSchema>;
/** Действие по окружению. */
export type EnvAction = z.infer<typeof EnvActionSchema>;

/**
 * Схемы кастомных сценариев («головы» тестов, созданных без кода).
 *
 * Кастомные сценарии хранятся в Mongo control-plane (коллекция custom_scenarios),
 * а не в git, поэтому их форма описана здесь схемой (а не через `defineScenario`).
 * Схема общая для двух потребителей:
 *   - control-plane — валидация CRUD и подмешивание в каталог;
 *   - e2e generic-спека — чтение выгруженного JSON-файла сценариев.
 */

import { z } from "zod";
import { EnvNameSchema, EnvActionSchema } from "./schema.js";
import { StepsSchema } from "./steps.js";

/**
 * Тело создания/обновления кастомного сценария (то, что принимает CRUD REST).
 * id, версия, таймстемпы и флаг архива проставляет control-plane.
 */
export const CustomScenarioInputSchema = z.object({
  /** Заголовок сценария (обязателен). */
  title: z.string().trim().min(1),
  /** Подробное описание (опционально). */
  description: z.string().trim().optional(),
  /** Непустой список шагов из белого списка шаблонов. */
  steps: StepsSchema,
  /** Наборы, в которые входит сценарий. По умолчанию — только «custom». */
  suites: z.array(z.string().trim().min(1)).min(1).default(["custom"]),
  /** Политика прогона по окружениям. Дефолт: dev='full', prod='full'. */
  envPolicy: z
    .record(EnvNameSchema, EnvActionSchema)
    .default({ dev: "full", prod: "full" }),
});

/** Тип входа CRUD (после дефолтов). */
export type CustomScenarioInput = z.infer<typeof CustomScenarioInputSchema>;
/** Тип входа CRUD (до дефолтов). */
export type CustomScenarioInputRaw = z.input<typeof CustomScenarioInputSchema>;

/**
 * Одна запись кастомного сценария в файле, который control-plane выгружает из
 * Mongo и передаёт generic-спеке через `QA_CUSTOM_SCENARIOS_FILE`.
 */
export const CustomScenarioFileEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  steps: StepsSchema,
});

/** Файл кастомных сценариев для generic-спеки (массив записей). */
export const CustomScenarioFileSchema = z.array(CustomScenarioFileEntrySchema);

/** Тип записи файла сценариев. */
export type CustomScenarioFileEntry = z.infer<
  typeof CustomScenarioFileEntrySchema
>;

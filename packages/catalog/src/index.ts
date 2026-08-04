/**
 * Публичный API пакета `@qa/catalog`.
 *
 * Реэкспортирует схемы, типы, `defineScenario()`, ручной чек-лист и сборщик
 * каталога для потребления сайдкарами `*.meta.ts`, раннером, ботом и панелью.
 */

export {
  CheckSchema,
  HitlSpecSchema,
  LlmCheckSchema,
  ScenarioMetaSchema,
  EnvNameSchema,
  EnvActionSchema,
} from "./schema.js";
export type {
  ScenarioMeta,
  ScenarioMetaInput,
  Check,
  HitlSpec,
  LlmCheck,
  EnvName,
  EnvAction,
} from "./schema.js";

export { defineScenario } from "./defineScenario.js";
export { manualChecklist } from "./manual/checklist.js";
export { buildCatalog } from "./build.js";
export type { BuildOptions, Catalog } from "./build.js";

// Шаблоны шагов кастомных сценариев (белый список; создание тестов без кода).
export {
  StepSchema,
  StepsSchema,
  STEP_TEMPLATES,
  describeStep,
} from "./steps.js";
export {
  GENERIC_WEB_PACK,
  MARACUYA_PACK,
  MARACUYA_PACK_V8,
  MARACUYA_PACK_V9,
  MARACUYA_PACK_V20,
  listTestPacks,
  resolveTestPack,
  resolveTestPacks,
  stepTemplatesForPacks,
  stepsSchemaForPacks,
} from "./packs.js";
export type { TestPackManifest } from "./packs.js";
export {
  TestPackInventorySchema,
  TestPackInventoryProjectSchema,
  TestPackInventoryTestSchema,
} from "./inventory.js";
export type {
  TestPackInventory,
  TestPackInventoryProject,
  TestPackInventoryTest,
} from "./inventory.js";
export type {
  Step,
  StepType,
  StepOfType,
  StepParamDoc,
  StepTemplateDoc,
} from "./steps.js";
export {
  CustomScenarioInputSchema,
  CustomScenarioFileEntrySchema,
  CustomScenarioFileSchema,
} from "./customScenario.js";
export type {
  CustomScenarioInput,
  CustomScenarioInputRaw,
  CustomScenarioFileEntry,
} from "./customScenario.js";

// Галерея готовых тест-заготовок («взять как свой» → редактируемая custom-копия).
export { SCENARIO_TEMPLATES } from "./templates/gallery.js";
export type { ScenarioTemplateDoc } from "./templates/gallery.js";

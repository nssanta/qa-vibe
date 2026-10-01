/**
 * Хелпер привязки меты QA-сценария к Playwright-спеку.
 *
 * Вешает на тест `beforeEach`, который проставляет в аннотации `testInfo`
 * идентификатор и заголовок сценария из его сайдкара `*.meta.ts`. Эти аннотации
 * попадают в JSON-репорт Playwright и позволяют раннеру/боту/панели связать
 * прогон конкретного теста с записью в `catalog.json` (по `scenario-id`).
 */

import type {
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "@playwright/test";
import type { ScenarioMeta } from "@qa/catalog";
import { profile } from "../config";
import { scenarioSkipReason } from "../env/safety";

/**
 * Минимальная структурная проекция объекта `test`: нужен лишь метод
 * `beforeEach` и `skip`. Позволяет принимать как базовый `test` из `@playwright/test`,
 * так и расширенные фикстурами варианты (web/admin/telegram), не завязываясь
 * на их конкретные типы аргументов.
 */
type TestApi = Pick<
  TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >,
  "beforeEach" | "skip"
>;

/**
 * Привязывает мету сценария к тестам файла.
 *
 * @param testApi Объект `test` спека (базовый или расширенный фикстурами).
 * @param meta Валидная мета сценария из соседнего `*.meta.ts`.
 * @returns void — регистрирует хук `beforeEach` как побочный эффект.
 */
export function annotateScenario(testApi: TestApi, meta: ScenarioMeta): void {
  // Static skip prevents beforeAll/afterAll from mutating a forbidden target.
  // A beforeEach skip alone would be too late for suite-level setup/cleanup.
  const skipReason = scenarioSkipReason(meta, profile);
  if (skipReason) testApi.skip(true, skipReason);
  testApi.beforeEach(async ({}, testInfo) => {
    testInfo.annotations.push({ type: "scenario-id", description: meta.id });
    testInfo.annotations.push({
      type: "scenario-title",
      description: meta.title,
    });
  });
}

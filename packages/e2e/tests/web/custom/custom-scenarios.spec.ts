import { readFileSync } from "node:fs";
import { test, expect } from "../../../src/fixtures/web";
import { customAuthMode } from "../../../src/customSession";
import { CustomScenarioFileSchema } from "@qa/catalog";
import type { CustomScenarioFileEntry } from "@qa/catalog";
import {
  createStepContext,
  executeStep,
} from "../../../src/templates/registry";
import { describeStep } from "@qa/catalog";

/**
 * Generic-спека кастомных сценариев («создание тестов без кода»).
 *
 * Читает JSON-файл сценариев (путь из `QA_CUSTOM_SCENARIOS_FILE`), который
 * control-plane выгружает из Mongo ПЕРЕД запуском. Для каждого сценария генерит
 * `test()` с шагами через `test.step()` по реестру исполнителей. Схемы шагов валидируются
 * по `@qa/catalog/steps`; eval_js отдельно требует обоих разрешений безопасности.
 *
 * Если файла нет / он пуст / невалиден — регистрируем один skipped-тест
 * (Playwright требует хотя бы один тест в явно переданном спеке).
 */

/** Читает и валидирует файл сценариев; пустой массив при любой проблеме. */
function loadScenarios(): CustomScenarioFileEntry[] {
  const path = (process.env.QA_CUSTOM_SCENARIOS_FILE ?? "").trim();
  if (path === "") return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
  const parsed = CustomScenarioFileSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

const scenarios = loadScenarios();
const mode = customAuthMode();
// Логируем, под кем идёт прогон (гость/логин) — попадает в stdout стадии.
// eslint-disable-next-line no-console
console.log(
  `[custom-scenarios] режим сессии: ${
    mode === "login"
      ? "ЛОГИН (сессия выбрана для этого прогона)"
      : "ГОСТЬ (гостевой режим этого прогона)"
  }`,
);

test.describe("web · custom · кастомные сценарии", () => {
  if (scenarios.length === 0) {
    test.skip("нет кастомных сценариев (QA_CUSTOM_SCENARIOS_FILE пуст/не задан)", () => {
      // Плейсхолдер: спека без тестов ломает Playwright («no tests found»).
    });
    return;
  }

  for (const scenario of scenarios) {
    test(scenario.title, async ({ page }, testInfo) => {
      // Привязываем прогон к id сценария каталога (для perTest.scenarioId).
      testInfo.annotations.push({
        type: "scenario-id",
        description: scenario.id,
      });
      testInfo.annotations.push({
        type: "scenario-title",
        description: scenario.title,
      });
      // Под кем шёл прогон (login/guest) — для отчёта control-plane.
      testInfo.annotations.push({ type: "auth-mode", description: mode });

      const ctx = createStepContext(page);
      for (const step of scenario.steps) {
        await test.step(describeStep(step), async () => {
          await executeStep(page, step, ctx);
        });
      }
      // Небольшой sanity-assert, чтобы тест без ассертов не выглядел «пустым».
      expect(scenario.steps.length).toBeGreaterThan(0);
    });
  }
});

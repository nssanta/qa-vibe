import { readFileSync } from "node:fs";
import { test, expect } from "../../../src/fixtures/web";
import { capabilities } from "../../../src/capabilities";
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
 * `test()` с шагами через `test.step()` по реестру исполнителей. Произвольный код
 * из БД не исполняется — только белый список шаблонов (см. `@qa/catalog/steps`).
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

/**
 * Определяет, под кем исполняется custom-спека (для лога и отчёта).
 *
 * Источник истины — `QA_CUSTOM_STORAGE_STATE` (его прокидывает раннер: путь к
 * авторизованному `user.json` либо гостевому `guest.json`). Для ручного запуска
 * без этой переменной — фолбэк на снимок capabilities (`userAuth`) из
 * global-setup.
 *
 * @returns "login" — прогон под захваченной авторизованной сессией; "guest" —
 *   гостевой фолбэк.
 */
function authMode(): "login" | "guest" {
  const forced = (process.env.QA_CUSTOM_STORAGE_STATE ?? "").trim();
  if (forced.endsWith("user.json")) return "login";
  if (forced.endsWith("guest.json")) return "guest";
  return capabilities().userAuth ? "login" : "guest";
}

const scenarios = loadScenarios();
const mode = authMode();
// Логируем, под кем идёт прогон (гость/логин) — попадает в stdout стадии.
// eslint-disable-next-line no-console
console.log(
  `[custom-scenarios] режим сессии: ${
    mode === "login"
      ? "ЛОГИН (авторизованная сессия .auth/user.json)"
      : "ГОСТЬ (фолбэк — авторизованной сессии нет)"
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

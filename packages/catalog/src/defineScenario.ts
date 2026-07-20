/**
 * Хелпер объявления меты сценария в сайдкарах `*.meta.ts`.
 *
 * Валидирует вход схемой, применяет дефолты и возвращает замороженный объект.
 * Глобального реестра нет — сборка каталога идёт сканом файлов (см. `build.ts`).
 */

import { ScenarioMetaSchema } from "./schema.js";
import type { ScenarioMeta, ScenarioMetaInput } from "./schema.js";

/**
 * Объявляет и валидирует мету одного сценария.
 *
 * @param input Мета сценария до применения дефолтов.
 * @returns Замороженная (Object.freeze) валидная мета с проставленными дефолтами.
 * @throws Error с понятным сообщением (включая id, если он задан), если вход
 *   не проходит валидацию схемой.
 */
export function defineScenario(input: ScenarioMetaInput): ScenarioMeta {
  const parsed = ScenarioMetaSchema.safeParse(input);
  if (!parsed.success) {
    // Пытаемся достать id из сырого входа для более понятной диагностики.
    const rawId =
      input && typeof input === "object" && "id" in input
        ? String((input as { id?: unknown }).id ?? "")
        : "";
    const where = rawId ? `сценарий "${rawId}"` : "сценарий (без id)";
    const issues = parsed.error.issues
      .map(
        (issue) =>
          `  - ${issue.path.join(".") || "(корень)"}: ${issue.message}`,
      )
      .join("\n");
    throw new Error(`Невалидная мета сценария: ${where}\n${issues}`);
  }
  return Object.freeze(parsed.data);
}

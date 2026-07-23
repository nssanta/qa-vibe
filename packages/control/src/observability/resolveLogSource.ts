/**
 * Резолвер источника логов (задача #42): выбирает {@link LogProvider} для
 * `GET /logs` — сначала пробует конфиг ИЗ ЦЕЛИ активного проекта (по `env`),
 * иначе — фолбэк на process-env (`QA_LOKI_*`/`QA_GRAFANA_*`, исторический
 * ЕДИНСТВЕННЫЙ источник, см. `loki.ts`). Порядок и фолбэк — по образцу
 * {@link gatewayTargetFromActiveProject} в `vault/gatewayTarget.ts` (та же
 * задача де-хардкода: данные проекта — приоритет, env — совместимость).
 */

import type { Store } from "../store/mongo.js";
import type { LogSourceConfig } from "../store/types.js";
import { getActiveProjectAndTarget } from "../store/projects.js";
import { lokiTargetFromEnv, queryLoki } from "./loki.js";
import { createLogProvider } from "./providers.js";
import type { LogProvider } from "./logSource.js";

/** Итог резолва — провайдер + откуда взят конфиг (для диагностики/логов). */
export interface ResolvedLogSource {
  provider: LogProvider;
  /** `"target"` — конфиг из TargetProfile.logSource активного проекта; `"env"` — фолбэк на process-env. */
  source: "target" | "env";
}

/**
 * Резолвит источник логов для окружения `envName`.
 *
 * Порядок:
 *  1. Ищем среди целей АКТИВНОГО проекта цель с `target.env === envName`
 *     (как {@link gatewayTargetFromActiveProject}). Если у неё задан
 *     `logSource` — строим провайдер из него (см. `providers.ts`):
 *       - `provider:"none"` ⇒ логи ЯВНО выключены для этой цели — возвращаем
 *         `null` БЕЗ фолбэка на env (явное решение владельца цели сильнее
 *         процесс-энва).
 *       - иначе — провайдер из реестра (`grafana-loki`/`loki`).
 *  2. Если подходящей цели нет, либо у неё `logSource` не задан вовсе
 *     (аддитивное поле — старые/неполные цели) — фолбэк на
 *     {@link lokiTargetFromEnv} (process-env `QA_GRAFANA_*`/`QA_LOKI_*`) —
 *     ИСТОРИЧЕСКИ ЕДИНСТВЕННЫЙ путь, поведение и формат строк НЕ меняются
 *     (используется тот же `queryLoki`, что и раньше).
 *  3. Ни то, ни другое не сконфигурировано ⇒ `null` (роут отвечает 503).
 *
 * Стор без поддержки проектов (неполный тестовый мок без коллекций
 * projects/settings) — трактуется как «активного проекта нет», молча уходим
 * в фолбэк на env (та же терпимость, что у `gatewayTargetFromActiveProject`).
 *
 * @param store     Store (для резолва активного проекта/целей).
 * @param envName   Имя окружения (`env` query-параметра роута `/logs`).
 * @param env       Словарь окружения (по умолчанию process.env) — для фолбэка.
 * @param fetchImpl Реализация fetch (по умолчанию — глобальный fetch; в тестах — стаб).
 * @returns Провайдер + источник конфига, либо `null`, если логи не сконфигурированы.
 */
export async function resolveLogSource(
  store: Store,
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedLogSource | null> {
  try {
    const { project } = await getActiveProjectAndTarget(store);
    const target = (project.targets ?? []).find((t) => t.env === envName);
    const logSource: LogSourceConfig | undefined = target?.logSource;
    if (logSource) {
      const provider = createLogProvider(logSource, fetchImpl);
      return provider ? { provider, source: "target" } : null;
    }
  } catch {
    // Неполный/тестовый стор (нет коллекций projects/settings) — считаем,
    // что активного проекта нет, и просто уходим в фолбэк ниже (см.
    // gatewayTargetFromActiveProject — тот же принцип терпимости).
  }

  const lokiTarget = lokiTargetFromEnv(envName, env);
  if (!lokiTarget) return null;
  return {
    source: "env",
    provider: {
      fetchLogs: (q) => queryLoki(lokiTarget, q, fetchImpl),
    },
  };
}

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
import type { Vault } from "../vault/vault.js";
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

/** A target explicitly configured logs, but its protected configuration is unusable. */
export class TargetLogSourceError extends Error {
  override name = "TargetLogSourceError";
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
  vault?: Pick<Vault, "openOpaqueSecret">,
): Promise<ResolvedLogSource | null> {
  let project:
    | Awaited<ReturnType<typeof getActiveProjectAndTarget>>["project"]
    | undefined;
  try {
    ({ project } = await getActiveProjectAndTarget(store));
  } catch {
    // Неполный/тестовый стор (нет коллекций projects/settings) — считаем,
    // что активного проекта нет, и просто уходим в фолбэк ниже (см.
    // gatewayTargetFromActiveProject — тот же принцип терпимости).
  }

  const target = project?.targets.find((t) => t.env === envName);
  const logSource: LogSourceConfig | undefined = target?.logSource;
  if (logSource) {
    // Mongo holds only `passwordEnc` for all new configs. Decrypt into a local
    // object for this one outbound call, never into HTTP/RunDoc/logs. A target
    // config that cannot decrypt must NOT fall through to a process-env target.
    const { passwordEnc, ...runtimeLogSource } = logSource;
    let password: string | undefined;
    if (passwordEnc !== undefined) {
      if (!vault) {
        throw new TargetLogSourceError(
          "Не удалось открыть защищённые настройки логов цели. Пересохрани источник логов.",
        );
      }
      try {
        password = vault.openOpaqueSecret(passwordEnc);
      } catch {
        throw new TargetLogSourceError(
          "Не удалось открыть защищённые настройки логов цели. Пересохрани источник логов.",
        );
      }
    }
    const provider = createLogProvider(
      {
        ...runtimeLogSource,
        ...(password !== undefined ? { password } : {}),
      },
      fetchImpl,
    );
    return provider ? { provider, source: "target" } : null;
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

/**
 * Клиент Loki через Grafana datasource-proxy (как в CLAUDE.md §9 платформы):
 * `GET {grafana}/api/datasources/proxy/uid/{uid}/loki/api/v1/query_range`
 * с Basic-auth. Используется для автоприкладывания логов сервисов к упавшим
 * прогонам (по `relatedServices` из «головы» сценария) и для логов on-demand
 * из панели/бота.
 *
 * Суффиксы лейблов сервисов различаются по стендам:
 *   prod → `-ru` / `-ru-prod`, dev → `-dev` (например `llm-orchestrator-dev`).
 *
 * ИСТОРИЧЕСКИ единственный источник логов control-plane (резолв ТОЛЬКО по
 * process-env `QA_GRAFANA_*`/`QA_LOKI_*`, см. {@link lokiTargetFromEnv}).
 * Задача #42 (гибкие/подключаемые провайдеры логов — платформа НЕ привязана
 * к Grafana/Loki) добавила провайдер-абстракцию поверх ({@link LogProvider}
 * в `logSource.ts`, реестр в `providers.ts`, резолв в `resolveLogSource.ts`):
 * `queryLoki`/`lokiTargetFromEnv` НИЖЕ остаются как есть (сигнатуры и
 * поведение не менялись, кроме опционального `fetchImpl` для тестов) — это
 * именно ФОЛБЭК-ветка резолвера, обеспечивающая обратную совместимость
 * («работал только env — продолжает работать один в один»). Сама сборка
 * LogQL-запроса/парсинг ответа вынесены в общий `logql.ts` — им же
 * пользуются НОВЫЕ провайдеры, чтобы не дублировать логику.
 */

import {
  buildLogQlSelector,
  buildQueryRangeParams,
  fetchLogQlRange,
} from "./logql.js";
import type { LogLine, LogQuery } from "./logSource.js";

/** Настройки подключения к одному стенду Grafana. */
export interface LokiTarget {
  /** База Grafana, например https://grafana.maracuya.dev */
  grafanaUrl: string;
  /** UID датасорса Loki. */
  datasourceUid: string;
  /** Basic-auth логин. */
  user: string;
  /** Basic-auth пароль. */
  password: string;
  /** Суффикс лейбла сервиса на стенде (например `-dev` или `-ru`). */
  serviceSuffix: string;
}

/** Одна строка лога. Совпадает по форме с {@link LogLine} (провайдер-абстракция). */
export type LokiLine = LogLine;

/** Параметры выборки. Совпадает по форме с {@link LogQuery} (провайдер-абстракция). */
export type LokiQuery = LogQuery;

/**
 * Выбирает логи сервисов из Loki за окно времени.
 *
 * @param target    Стенд Grafana/Loki.
 * @param q         Параметры запроса.
 * @param fetchImpl Реализация fetch (по умолчанию — глобальный fetch; в тестах — стаб).
 * @returns Строки логов (по всем сервисам, отсортированы по времени).
 */
export async function queryLoki(
  target: LokiTarget,
  q: LokiQuery,
  fetchImpl: typeof fetch = fetch,
): Promise<LokiLine[]> {
  const base = `${target.grafanaUrl.replace(/\/$/, "")}/api/datasources/proxy/uid/${target.datasourceUid}/loki/api/v1/query_range`;
  const auth =
    "Basic " +
    Buffer.from(`${target.user}:${target.password}`).toString("base64");
  const out: LokiLine[] = [];

  for (const service of q.services) {
    const label = `${service}${target.serviceSuffix}`;
    const selector = buildLogQlSelector("service_name", label);
    const params = buildQueryRangeParams(selector, q);
    // eslint-disable-next-line no-await-in-loop
    const lines = await fetchLogQlRange(base, params, auth, label, fetchImpl);
    out.push(...lines);
  }

  out.sort((a, b) => a.ts.getTime() - b.ts.getTime());
  return out;
}

/**
 * Резолвит LokiTarget по имени окружения из env-переменных control-plane:
 * `QA_GRAFANA_URL_<ENV>`, `QA_GRAFANA_USER_<ENV>`, `QA_GRAFANA_PASSWORD_<ENV>`,
 * `QA_LOKI_UID` (общий), `QA_LOKI_SUFFIX_<ENV>`. Возвращает null, если стенд
 * не сконфигурирован (фича логов тогда просто выключена).
 */
export function lokiTargetFromEnv(
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
): LokiTarget | null {
  const up = envName.toUpperCase();
  const grafanaUrl = env[`QA_GRAFANA_URL_${up}`];
  const user = env[`QA_GRAFANA_USER_${up}`];
  const password = env[`QA_GRAFANA_PASSWORD_${up}`];
  const datasourceUid = env.QA_LOKI_UID;
  const serviceSuffix = env[`QA_LOKI_SUFFIX_${up}`];
  if (
    !grafanaUrl ||
    !user ||
    !password ||
    !datasourceUid ||
    serviceSuffix === undefined
  ) {
    return null;
  }
  return { grafanaUrl, user, password, datasourceUid, serviceSuffix };
}

/**
 * Реестр провайдеров источника логов (задача #42) — платформа НЕ привязана к
 * одному стеку набдюдаемости: добавление нового провайдера — новая запись в
 * {@link PROVIDER_REGISTRY} с фабрикой того же вида, без правки резолвера
 * (`resolveLogSource.ts`) или роута (`GET /logs`).
 *
 * Обе фабрики ниже переиспользуют общий билдер LogQL-запроса (`logql.ts`) —
 * различие только в том, ЧЕРЕЗ ЧТО идёт HTTP (Grafana datasource-proxy или
 * Loki напрямую) и есть ли обязательный basic-auth.
 */

import type { LogSourceConfig } from "../store/types.js";
import type { LogLine, LogProvider, LogQuery } from "./logSource.js";
import {
  buildLogQlSelector,
  buildQueryRangeParams,
  fetchLogQlRange,
} from "./logql.js";

/** Лейбл сервиса по умолчанию (переопределяется `LogSourceConfig.serviceLabel`). */
const DEFAULT_SERVICE_LABEL = "service_name";

/** Собирает готовый заголовок `Authorization: Basic ...` (или undefined без логина/пароля). */
function basicAuthHeader(user?: string, password?: string): string | undefined {
  if (!user && !password) return undefined;
  return (
    "Basic " + Buffer.from(`${user ?? ""}:${password ?? ""}`).toString("base64")
  );
}

/** Общий цикл «по каждому сервису — запрос — слить и отсортировать по времени». */
async function fetchAllServices(
  services: string[],
  q: LogQuery,
  run: (service: string) => Promise<LogLine[]>,
): Promise<LogLine[]> {
  const out: LogLine[] = [];
  for (const service of services) {
    // eslint-disable-next-line no-await-in-loop
    out.push(...(await run(service)));
  }
  out.sort((a, b) => a.ts.getTime() - b.ts.getTime());
  return out;
}

/**
 * Провайдер `grafana-loki`: запрос через Grafana datasource-proxy (тот же
 * HTTP-путь, что и исторический `loki.ts`), но конфиг — из
 * {@link LogSourceConfig} КОНКРЕТНОЙ цели проекта, а не из process-env.
 *
 * В ОТЛИЧИЕ от env-фолбэка (`queryLoki`/`LokiTarget.serviceSuffix`) — суффикса
 * стенда здесь нет: значения `q.services` используются КАК ЕСТЬ в качестве
 * значения лейбла сервиса (конфиг уже привязан к одной конкретной цели/стенду,
 * добавлять суффикс избыточно). Нужны доп. статические лейблы — см. `extraLabels`.
 *
 * @param cfg       Конфигурация цели (обязательны `url`, `datasourceUid`, `user`, `password`).
 * @param fetchImpl Реализация fetch (по умолчанию — глобальный fetch; в тестах — стаб).
 */
export function createGrafanaLokiProvider(
  cfg: LogSourceConfig,
  fetchImpl: typeof fetch = fetch,
): LogProvider {
  const base = `${(cfg.url ?? "").replace(/\/$/, "")}/api/datasources/proxy/uid/${cfg.datasourceUid}/loki/api/v1/query_range`;
  const auth = basicAuthHeader(cfg.user, cfg.password);
  const label = cfg.serviceLabel ?? DEFAULT_SERVICE_LABEL;
  return {
    fetchLogs(q: LogQuery): Promise<LogLine[]> {
      return fetchAllServices(q.services, q, (service) => {
        const selector = buildLogQlSelector(label, service, cfg.extraLabels);
        const params = buildQueryRangeParams(selector, q);
        return fetchLogQlRange(base, params, auth, service, fetchImpl);
      });
    },
  };
}

/**
 * Провайдер `loki`: запрос НАПРЯМУЮ в Loki (`{url}/loki/api/v1/query_range`),
 * без Grafana. Basic-auth опционален (некоторые голые инсталляции Loki стоят
 * за reverse-proxy с basic-auth, некоторые — без) — заголовок добавляется,
 * только если задан хотя бы `user` или `password`.
 *
 * @param cfg       Конфигурация цели (обязателен `url`; `user`/`password` опциональны).
 * @param fetchImpl Реализация fetch (по умолчанию — глобальный fetch; в тестах — стаб).
 */
export function createDirectLokiProvider(
  cfg: LogSourceConfig,
  fetchImpl: typeof fetch = fetch,
): LogProvider {
  const base = `${(cfg.url ?? "").replace(/\/$/, "")}/loki/api/v1/query_range`;
  const auth = basicAuthHeader(cfg.user, cfg.password);
  const label = cfg.serviceLabel ?? DEFAULT_SERVICE_LABEL;
  return {
    fetchLogs(q: LogQuery): Promise<LogLine[]> {
      return fetchAllServices(q.services, q, (service) => {
        const selector = buildLogQlSelector(label, service, cfg.extraLabels);
        const params = buildQueryRangeParams(selector, q);
        return fetchLogQlRange(base, params, auth, service, fetchImpl);
      });
    },
  };
}

/** Фабрика провайдера по конфигу цели (см. {@link PROVIDER_REGISTRY}). */
type ProviderFactory = (
  cfg: LogSourceConfig,
  fetchImpl?: typeof fetch,
) => LogProvider;

/**
 * Реестр фабрик по имени провайдера — ЕДИНСТВЕННОЕ место, которое нужно
 * дополнить новой записью при добавлении нового стека логов (напр. когда-то
 * `elasticsearch`/`cloudwatch`/`docker-logs`). `"none"` намеренно НЕ в
 * реестре — это «явно выключено», обрабатывается резолвером ДО обращения к
 * реестру (см. `resolveLogSource.ts`).
 */
const PROVIDER_REGISTRY: Record<string, ProviderFactory> = {
  "grafana-loki": createGrafanaLokiProvider,
  loki: createDirectLokiProvider,
};

/**
 * Создаёт провайдер по конфигу. Возвращает `null` для `"none"` (логи явно
 * выключены для этой цели) и для неизвестного/будущего значения `provider`
 * (граничный случай — трактуется как «не сконфигурировано», а не падение).
 *
 * @param cfg       Конфигурация источника логов цели.
 * @param fetchImpl Реализация fetch (пробрасывается в фабрику).
 */
export function createLogProvider(
  cfg: LogSourceConfig,
  fetchImpl?: typeof fetch,
): LogProvider | null {
  if (cfg.provider === "none") return null;
  const factory = PROVIDER_REGISTRY[cfg.provider];
  if (!factory) return null;
  return factory(cfg, fetchImpl);
}

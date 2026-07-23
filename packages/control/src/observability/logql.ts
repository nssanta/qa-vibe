/**
 * Общий билдер LogQL-запросов к Loki (`query_range`) — переиспользуется ОБОИМИ
 * провайдерами (`grafana-loki` через datasource-proxy Grafana и «голый»
 * `loki` напрямую, см. `providers.ts`), а также старым env-based клиентом
 * (`loki.ts`), чтобы не дублировать сборку селектора/параметров/парсинг
 * ответа между HTTP-путями «через Grafana» и «напрямую в Loki».
 */

import type { LogLine } from "./logSource.js";

/** Экранирует строку для вставки в LogQL-фильтр `|~ "..."`. */
export function escapeLogql(s: string): string {
  return s
    .replace(/[\\"]/g, (m) => `\\${m}`)
    .replace(/([.*+?^${}()|[\]])/g, "\\$1");
}

/**
 * Строит LogQL-селектор `{label="value", extra1="v1", ...}` — сервисный
 * лейбл ВСЕГДА первый, доп. статические лейблы (`LogSourceConfig.extraLabels`)
 * добавляются следом в порядке ключей объекта.
 *
 * @param serviceLabelKey   Имя лейбла сервиса (обычно `service_name`).
 * @param serviceLabelValue Значение лейбла сервиса (уже с суффиксом стенда,
 *                          если он нужен — сборка суффикса не забота этого модуля).
 * @param extraLabels       Доп. статические лейблы селектора.
 */
export function buildLogQlSelector(
  serviceLabelKey: string,
  serviceLabelValue: string,
  extraLabels?: Record<string, string>,
): string {
  const parts = [`${serviceLabelKey}="${serviceLabelValue}"`];
  for (const [k, v] of Object.entries(extraLabels ?? {})) {
    parts.push(`${k}="${v}"`);
  }
  return `{${parts.join(", ")}}`;
}

/** Опции окна/фильтра/лимита запроса `query_range`. */
export interface QueryRangeOptions {
  from: Date;
  to: Date;
  contains?: string;
  limit?: number;
}

/**
 * Строит query-параметры `query_range`: LogQL-селектор (+ подстрока-фильтр,
 * если задана), окно времени (наносекунды epoch — формат Loki) и лимит.
 */
export function buildQueryRangeParams(
  selector: string,
  opts: QueryRangeOptions,
): URLSearchParams {
  let query = selector;
  if (opts.contains) query += ` |~ "${escapeLogql(opts.contains)}"`;
  return new URLSearchParams({
    query,
    start: `${opts.from.getTime()}000000`,
    end: `${opts.to.getTime()}000000`,
    limit: String(opts.limit ?? 100),
    direction: "backward",
  });
}

/** Тело ответа Loki `query_range` (нужные нам поля). */
interface LokiQueryRangeBody {
  data?: { result?: { values?: [string, string][] }[] };
}

/**
 * Исполняет ОДИН HTTP-запрос `query_range` (Grafana-proxy ИЛИ голый Loki —
 * разница только в `endpoint`/`authHeader`, которые собирает вызывающий
 * провайдер) и парсит ответ в {@link LogLine}[] с проставленным `service`.
 *
 * HTTP-ошибка НЕ бросается — как и в прежнем `loki.ts`, отдаётся одна строка
 * с диагностикой (`[loki] запрос не удался: HTTP …`), чтобы одна упавшая
 * поднявшая сервис-запись не рушила выборку по остальным сервисам.
 *
 * @param endpoint     Полный URL `query_range` (без query-строки).
 * @param params       Query-параметры (см. {@link buildQueryRangeParams}).
 * @param authHeader   Готовый заголовок `Authorization` (например `Basic ...`); пусто ⇒ без заголовка.
 * @param serviceLabel Значение лейбла сервиса — проставляется в `LogLine.service`.
 * @param fetchImpl    Реализация fetch (по умолчанию — глобальный fetch; в тестах — стаб).
 */
export async function fetchLogQlRange(
  endpoint: string,
  params: URLSearchParams,
  authHeader: string | undefined,
  serviceLabel: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LogLine[]> {
  const res = await fetchImpl(`${endpoint}?${params}`, {
    headers: authHeader ? { Authorization: authHeader } : undefined,
  });
  if (!res.ok) {
    return [
      {
        ts: new Date(),
        service: serviceLabel,
        line: `[loki] запрос не удался: HTTP ${res.status}`,
      },
    ];
  }
  const body = (await res.json()) as LokiQueryRangeBody;
  const out: LogLine[] = [];
  for (const stream of body.data?.result ?? []) {
    for (const [ns, line] of stream.values ?? []) {
      out.push({ ts: new Date(Number(ns) / 1e6), line, service: serviceLabel });
    }
  }
  return out;
}

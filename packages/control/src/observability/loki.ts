/**
 * Клиент Loki через Grafana datasource-proxy (как в CLAUDE.md §9 платформы):
 * `GET {grafana}/api/datasources/proxy/uid/{uid}/loki/api/v1/query_range`
 * с Basic-auth. Используется для автоприкладывания логов сервисов к упавшим
 * прогонам (по `relatedServices` из «головы» сценария) и для логов on-demand
 * из панели/бота.
 *
 * Суффиксы лейблов сервисов различаются по стендам:
 *   prod → `-ru` / `-ru-prod`, dev → `-dev` (например `llm-orchestrator-dev`).
 */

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

/** Одна строка лога. */
export interface LokiLine {
  ts: Date;
  line: string;
  service: string;
}

/** Параметры выборки. */
export interface LokiQuery {
  /** Имена сервисов платформы БЕЗ суффикса стенда (llm-orchestrator, …). */
  services: string[];
  /** Начало окна. */
  from: Date;
  /** Конец окна. */
  to: Date;
  /** Подстрока-фильтр (опционально; экранируется). */
  contains?: string;
  /** Максимум строк на сервис. */
  limit?: number;
}

/** Экранирует строку для вставки в LogQL-фильтр `|~ "..."`. */
function escapeLogql(s: string): string {
  return s
    .replace(/[\\"]/g, (m) => `\\${m}`)
    .replace(/([.*+?^${}()|[\]])/g, "\\$1");
}

/**
 * Выбирает логи сервисов из Loki за окно времени.
 *
 * @param target Стенд Grafana/Loki.
 * @param q      Параметры запроса.
 * @returns Строки логов (по всем сервисам, отсортированы по времени).
 */
export async function queryLoki(
  target: LokiTarget,
  q: LokiQuery,
): Promise<LokiLine[]> {
  const base = `${target.grafanaUrl.replace(/\/$/, "")}/api/datasources/proxy/uid/${target.datasourceUid}/loki/api/v1/query_range`;
  const auth =
    "Basic " +
    Buffer.from(`${target.user}:${target.password}`).toString("base64");
  const out: LokiLine[] = [];

  for (const service of q.services) {
    const label = `${service}${target.serviceSuffix}`;
    let logql = `{service_name="${label}"}`;
    if (q.contains) logql += ` |~ "${escapeLogql(q.contains)}"`;

    const params = new URLSearchParams({
      query: logql,
      start: `${q.from.getTime()}000000`,
      end: `${q.to.getTime()}000000`,
      limit: String(q.limit ?? 100),
      direction: "backward",
    });

    const res = await fetch(`${base}?${params}`, {
      headers: { Authorization: auth },
    });
    if (!res.ok) {
      out.push({
        ts: new Date(),
        service: label,
        line: `[loki] запрос не удался: HTTP ${res.status}`,
      });
      continue;
    }
    const body = (await res.json()) as {
      data?: { result?: { values?: [string, string][] }[] };
    };
    for (const stream of body.data?.result ?? []) {
      for (const [ns, line] of stream.values ?? []) {
        out.push({ ts: new Date(Number(ns) / 1e6), line, service: label });
      }
    }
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

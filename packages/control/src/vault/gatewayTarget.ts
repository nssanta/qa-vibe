/**
 * Резолвит адреса API-шлюза и веб-фронтенда стенда по имени окружения
 * (`env` аккаунта/сессии vault: `dev`/`prod`/`local` и т.п.) — нужен для
 * серверного пробинга живости сессии (см. gatewayProbe.ts,
 * POST /vault/sessions/:id/probe).
 *
 * Встроенные дефолты соответствуют публичным профилям стендов из
 * `packages/e2e/src/env/profiles.ts` (это не секрет — адреса открытых
 * фронтенда/API платформы). Переопределяются через env
 * `QA_GATEWAY_API_URL_<ENV>` / `QA_GATEWAY_WEB_URL_<ENV>` — на случай нового
 * стенда без правки кода (по образцу QA_GRAFANA_URL_<ENV> в observability/loki.ts).
 */

/** Адреса одного стенда, нужные для серверного пробинга сессии. */
export interface GatewayTarget {
  /** Базовый URL API-шлюза с префиксом `/api/v1` (напр. `.../gateway/api/v1`). */
  apiUrl: string;
  /** URL веб-фронтенда стенда (для заголовка Origin приватного запроса). */
  webUrl: string;
}

/** Встроенные дефолты по известным стендам платформы. */
const BUILTIN: Record<string, GatewayTarget> = {
  prod: {
    apiUrl: "https://api.maracuya.ru/gateway/api/v1",
    webUrl: "https://chat.maracuya.ru",
  },
  dev: {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  },
  local: {
    apiUrl: "http://127.0.0.1:8000/gateway/api/v1",
    webUrl: "http://localhost:3000",
  },
};

/**
 * Резолвит {@link GatewayTarget} по имени окружения.
 *
 * @param envName Имя окружения (env аккаунта/сессии vault).
 * @param env     Словарь окружения (по умолчанию process.env).
 * @returns Адреса стенда или null, если стенд не известен и не сконфигурирован.
 */
export function gatewayTargetFromEnv(
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
): GatewayTarget | null {
  const up = envName.toUpperCase();
  const apiUrl = env[`QA_GATEWAY_API_URL_${up}`] ?? BUILTIN[envName]?.apiUrl;
  const webUrl = env[`QA_GATEWAY_WEB_URL_${up}`] ?? BUILTIN[envName]?.webUrl;
  if (!apiUrl || !webUrl) return null;
  return { apiUrl, webUrl };
}

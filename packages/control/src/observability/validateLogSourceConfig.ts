/**
 * Валидация тела `PUT /projects/:id/targets/:targetId/log-source` (задача
 * #42) в {@link LogSourceConfig}. Требования к обязательным полям зависят от
 * провайдера — сверяются здесь, а не в общем upsert цели
 * (`POST /projects/:id/targets`), у которого свой набор обязательных полей
 * (адреса стенда) и своя семантика (см. `http/routes/projects.ts`).
 */

import type { LogSourceConfig, LogSourceProvider } from "../store/types.js";

const KNOWN_PROVIDERS: readonly LogSourceProvider[] = [
  "grafana-loki",
  "loki",
  "none",
];

/** Непустая строка тела запроса (обрезанная) либо undefined. */
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** Результат валидации: успех с готовым конфигом либо текст ошибки для 400. */
export type LogSourceConfigValidation =
  { ok: true; config: LogSourceConfig } | { ok: false; error: string };

/**
 * Разбирает и валидирует тело запроса в {@link LogSourceConfig}.
 *
 * @param body Сырое тело `PUT .../log-source` (`req.body`, unknown).
 * @returns Готовый конфиг либо текст ошибки (400).
 */
export function validateLogSourceConfig(
  body: unknown,
): LogSourceConfigValidation {
  if (body === null || typeof body !== "object") {
    return { ok: false, error: "тело запроса должно быть объектом" };
  }
  const b = body as Record<string, unknown>;

  const provider = b.provider;
  if (
    typeof provider !== "string" ||
    !KNOWN_PROVIDERS.includes(provider as LogSourceProvider)
  ) {
    return {
      ok: false,
      error: `provider обязателен и должен быть одним из: ${KNOWN_PROVIDERS.join(", ")}`,
    };
  }

  const config: LogSourceConfig = { provider: provider as LogSourceProvider };
  const url = str(b.url);
  const user = str(b.user);
  const password = str(b.password);
  const datasourceUid = str(b.datasourceUid);
  const serviceLabel = str(b.serviceLabel);
  const gatewayContainer = str(b.gatewayContainer);
  if (url) config.url = url;
  if (user) config.user = user;
  if (password) config.password = password;
  if (datasourceUid) config.datasourceUid = datasourceUid;
  if (serviceLabel) config.serviceLabel = serviceLabel;
  if (gatewayContainer) config.gatewayContainer = gatewayContainer;

  if (b.extraLabels !== undefined) {
    if (b.extraLabels === null || typeof b.extraLabels !== "object") {
      return { ok: false, error: "extraLabels должен быть объектом строк" };
    }
    const extra: Record<string, string> = {};
    for (const [k, v] of Object.entries(
      b.extraLabels as Record<string, unknown>,
    )) {
      if (typeof v !== "string") {
        return {
          ok: false,
          error: `extraLabels.${k} должен быть строкой`,
        };
      }
      extra[k] = v;
    }
    if (Object.keys(extra).length > 0) config.extraLabels = extra;
  }

  if (config.provider === "grafana-loki") {
    if (
      !config.url ||
      !config.user ||
      !config.password ||
      !config.datasourceUid
    ) {
      return {
        ok: false,
        error:
          "provider=grafana-loki требует url, user, password и datasourceUid",
      };
    }
  }
  if (config.provider === "loki" && !config.url) {
    return { ok: false, error: "provider=loki требует url" };
  }

  return { ok: true, config };
}

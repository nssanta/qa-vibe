import type { Store } from "../store/mongo.js";
import {
  BUILTIN_GATEWAY_TARGETS,
  getActiveProjectDoc,
} from "../store/projects.js";

/**
 * Резолвит адреса API-шлюза и веб-фронтенда стенда по имени окружения
 * (`env` аккаунта/сессии vault: `dev`/`prod`/`local` и т.п.) — нужен для
 * серверного пробинга живости сессии (см. gatewayProbe.ts,
 * POST /vault/sessions/:id/probe).
 *
 * Дефолты по стендам платформы — теперь ДАННЫЕ профиля цели дефолтного
 * проекта (см. store/projects.ts BUILTIN_GATEWAY_TARGETS), а не хардкод
 * здесь: {@link gatewayTargetFromActiveProject} резолвит их из АКТИВНОГО
 * проекта; {@link gatewayTargetFromEnv} (BUILTIN + env-оверрайд) остаётся как
 * низкоуровневый фолбэк — на случай стенда без проектов (напр. неполный
 * тестовый стор) безопасный fallback только для старых embedded-store без поддержки проектов.
 * Переопределяются через env `QA_GATEWAY_API_URL_<ENV>` /
 * `QA_GATEWAY_WEB_URL_<ENV>` (по образцу QA_GRAFANA_URL_<ENV> в
 * observability/loki.ts).
 */

/** Адреса одного стенда, нужные для серверного пробинга сессии. */
export interface GatewayTarget {
  /** Базовый URL API-шлюза с префиксом `/api/v1` (напр. `.../gateway/api/v1`). */
  apiUrl: string;
  /** URL веб-фронтенда стенда (для заголовка Origin приватного запроса). */
  webUrl: string;
}

/**
 * Резолвит {@link GatewayTarget} по имени окружения — низкоуровневый фолбэк
 * (BUILTIN_GATEWAY_TARGETS + env-оверрайд), НЕ знает о проектах. Предпочитайте
 * {@link gatewayTargetFromActiveProject} там, где есть Store.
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
  const apiUrl =
    env[`QA_GATEWAY_API_URL_${up}`] ?? BUILTIN_GATEWAY_TARGETS[envName]?.apiUrl;
  const webUrl =
    env[`QA_GATEWAY_WEB_URL_${up}`] ?? BUILTIN_GATEWAY_TARGETS[envName]?.webUrl;
  if (!apiUrl || !webUrl) return null;
  return { apiUrl, webUrl };
}

/**
 * Resolve only one explicitly configured target in a project-aware store.
 * Missing/ambiguous targets fail closed: probing a generic project's session
 * must never send its cookies to a product-specific fallback. Database failures
 * propagate instead of silently changing the destination. Only old embedded
 * stores without project support retain the environment compatibility fallback.
 */
export async function gatewayTargetFromActiveProject(
  store: Store,
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GatewayTarget | null> {
  if (!store.projects || !store.settings)
    return gatewayTargetFromEnv(envName, env);
  const project = await getActiveProjectDoc(store);
  const targets = (project.targets ?? []).filter(
    (target) => target.env === envName,
  );
  if (targets.length !== 1) return null;
  const target = targets[0]!;
  return target.apiUrl
    ? { apiUrl: target.apiUrl, webUrl: target.webUrl }
    : null;
}

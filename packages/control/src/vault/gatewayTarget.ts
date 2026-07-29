import type { Store } from "../store/mongo.js";
import {
  BUILTIN_GATEWAY_TARGETS,
  getActiveProjectAndTarget,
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
 * тестовый стор) или окружения, для которого в активном проекте цели нет.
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
 * Резолвит {@link GatewayTarget} по имени окружения ИЗ АКТИВНОГО ПРОЕКТА: ищет
 * среди целей активного проекта ту, чей `TargetProfile.env` совпадает с
 * `envName` — так адреса стенда берутся из данных проекта, а не из хардкода.
 *
 * Фолбэк на {@link gatewayTargetFromEnv} (BUILTIN + env-оверрайд), если:
 *  - активный проект не резолвится (неполный стор — напр. тестовый мок без
 *    коллекций projects/settings — ошибка гасится, трактуется как «проекта нет»);
 *  - у активного проекта нет цели с таким env.
 *
 * @param store   Store (для резолва активного проекта/целей).
 * @param envName Имя окружения (env аккаунта/сессии vault).
 * @param env     Словарь окружения (по умолчанию process.env) — для фолбэка.
 * @returns Адреса стенда или null, если ни проект, ни фолбэк не знают стенд.
 */
export async function gatewayTargetFromActiveProject(
  store: Store,
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GatewayTarget | null> {
  try {
    const { project } = await getActiveProjectAndTarget(store);
    const target = (project.targets ?? []).find((t) => t.env === envName);
    if (target?.apiUrl) return { apiUrl: target.apiUrl, webUrl: target.webUrl };
  } catch {
    // Неполный/тестовый стор (нет коллекций projects/settings) — считаем,
    // что активного проекта нет, и просто уходим в фолбэк ниже.
  }
  return gatewayTargetFromEnv(envName, env);
}

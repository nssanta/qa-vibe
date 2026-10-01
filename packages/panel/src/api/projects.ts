import { apiFetch } from "../api";

/**
 * API-модуль раздела «Проекты» — организационный контейнер верхнего уровня
 * (как выбор ENV, но шире): под каждым проектом живёт набор ЦЕЛЕЙ (target) —
 * профилей «сайт + креды» (webUrl/apiUrl/adminUrl + cookie сессии), между
 * которыми переключаются. Активные проект и цель скоупят все прочие данные
 * панели на бэке, поэтому смена активного проекта требует глобального рефреша.
 *
 * Контракт бэка (control-plane, готов; строим строго по нему, не угадываем):
 *  GET    /projects                                   → { projects }
 *  POST   /projects            {name, note?}          → 201 { project } (сид шаблонами)
 *  PUT    /projects/:id        {name?, note?, packRefs?} → { project }
 *  DELETE /projects/:id                               → { ok } (409, если последний/дефолтный)
 *  POST   /projects/:id/targets {id?, name, env, webUrl, apiUrl, adminUrl?,
 *                                sessionCookieName?, sessionCookieDomain?}
 *                                                     → 201 (без id) / 200 (с id) { project }
 *  DELETE /projects/:id/targets/:targetId             → { ok }
 *  POST   /projects/:id/targets/:targetId/activate    → { project }
 *  POST   /projects/:id/activate                      → { project }
 *  GET    /projects/active                            → { project, target }
 *  PUT    /projects/:id/targets/:targetId/log-source  {LogSourceConfig}
 *                                                     → { project, target }
 *  DELETE /projects/:id/targets/:targetId/log-source  → { project, target }
 *                                                       (снимает конфиг — цель
 *                                                       возвращается к фолбэку
 *                                                       на process-env)
 */

/**
 * Провайдер источника логов ОДНОЙ цели (задача #42 — платформа не привязана к
 * одному стеку наблюдаемости): `"grafana-loki"` — через Grafana
 * datasource-proxy; `"loki"` — напрямую в Loki, без Grafana; `"none"` — логи
 * для этой цели ЯВНО выключены (не путать с отсутствием `logSource` вовсе —
 * это «конфига нет, фолбэк на process-env», см. control/src/observability/
 * resolveLogSource.ts).
 */
export type LogSourceProvider = "grafana-loki" | "loki" | "none";

/**
 * Конфигурация источника логов цели (см. `LogSourceConfig` на бэке,
 * store/types.ts). Обязательность полей зависит от провайдера (проверяется
 * на бэке, `validateLogSourceConfig`): `grafana-loki` требует `url`, `user`,
 * `password`, `datasourceUid`; `loki` требует только `url`; `none` — ничего.
 */
export interface LogSourceConfig {
  provider: LogSourceProvider;
  /** База Grafana (`grafana-loki`) или база Loki (`loki`). */
  url?: string;
  /** Basic-auth логин. */
  user?: string;
  /** Basic-auth пароль. Передаётся только при сохранении; сервер шифрует его и никогда не возвращает. */
  password?: string;
  /** UID датасорса Loki в Grafana (только для `grafana-loki`). */
  datasourceUid?: string;
  /** Имя лейбла сервиса в LogQL; пусто ⇒ дефолт `"service_name"`. */
  serviceLabel?: string;
  /** Доп. статические лейблы LogQL-селектора. */
  extraLabels?: Record<string, string>;
}

/**
 * Профиль ЦЕЛИ проекта — «куда и под чем гоняем»: адреса стенда (веб/API/админка)
 * и параметры cookie сессии. Именно это делает платформу generic (не завязанной
 * на конкретный продукт): у каждого проекта свои сайты и креды.
 */
export interface TargetProfile {
  /** Стабильный идентификатор цели в рамках проекта. */
  id: string;
  /** Человекочитаемое название цели (напр. «Прод», «Стейдж RU»). */
  name: string;
  /** Метка окружения цели (свободная строка: prod / staging / dev / …). */
  env: string;
  /** Safety classification is independent from the target's display name/env. */
  riskClass?: "safe" | "live";
  /** Additional trusted origins for SSO and popups. */
  allowedOrigins?: string[];
  /** Базовый URL веб-приложения. */
  webUrl: string;
  /** Базовый URL API. */
  apiUrl?: string;
  /** URL админ-панели (опционально). */
  adminUrl?: string;
  /** Имя cookie сессии (опционально) — для импорта состояния браузера. */
  sessionCookieName?: string;
  /** Домен cookie сессии (опционально). */
  sessionCookieDomain?: string;
  /** Заметка к цели (только для показа — эндпоинт сохранения её не принимает). */
  note?: string;
  /**
   * Конфигурация источника логов ЭТОЙ цели (задача #42). Отсутствует у старых
   * целей и целей, для которых конфиг не задавали, — тогда бэк резолвит логи
   * фолбэком на process-env (`QA_LOKI_*`/`QA_GRAFANA_*`).
   */
  logSource?: LogSourceConfig;
}

/** Exact installed pack version attached to a project. */
export interface ProjectPackRef {
  id: string;
  version: string;
}

/**
 * Проект — контейнер целей. `activeTargetId` указывает активную цель проекта,
 * `isDefault` помечает дефолтный проект (его нельзя удалить, как и последний).
 */
export interface ProjectDoc {
  /** ObjectId проекта (сериализуется бэком как hex-строка). */
  _id: string;
  name: string;
  note?: string;
  createdAt: string;
  targets: TargetProfile[];
  /** Id активной цели проекта (если задана). */
  activeTargetId?: string;
  /** Подключённые immutable test pack-версии; generic-web всегда неявно доступен. */
  packRefs?: ProjectPackRef[];
  /** Дефолтный проект — защищён от удаления. */
  isDefault?: boolean;
}

/**
 * Тело сохранения цели (POST /projects/:id/targets): БЕЗ `id` — добавить новую
 * цель (201), С `id` — обновить существующую (200). Опциональные поля, не
 * заданные вызывающим кодом, в payload не кладём.
 */
export interface TargetInput {
  /** Задан — обновляем эту цель; не задан — добавляем новую. */
  id?: string;
  name: string;
  env: string;
  riskClass?: "safe" | "live";
  allowedOrigins?: string[];
  webUrl: string;
  apiUrl?: string;
  adminUrl?: string;
  sessionCookieName?: string;
  sessionCookieDomain?: string;
}

// ── Проекты ──────────────────────────────────────────────────────────────────

/** GET /projects — список всех проектов с их целями. */
export function listProjects(
  signal?: AbortSignal,
): Promise<{ projects: ProjectDoc[] }> {
  return apiFetch<{ projects: ProjectDoc[] }>("/projects", { signal });
}

/**
 * GET /projects/active — активные проект и его активная цель (скоуп всей панели).
 * `target` может быть null, если у активного проекта ещё не выбрана цель.
 */
export function getActiveProject(
  signal?: AbortSignal,
): Promise<{ project: ProjectDoc; target: TargetProfile | null }> {
  return apiFetch<{ project: ProjectDoc; target: TargetProfile | null }>(
    "/projects/active",
    { signal },
  );
}

/**
 * POST /projects — создать проект (201). Бэк автоматически засеивает новый
 * проект шаблонами сценариев/каталога.
 */
export function createProject(body: {
  name: string;
  note?: string;
}): Promise<{ project: ProjectDoc }> {
  return apiFetch<{ project: ProjectDoc }>("/projects", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /projects/:id — metadata edits preserve packs; packRefs replaces the full list. */
export function updateProject(
  id: string,
  body: { name?: string; note?: string; packRefs?: ProjectPackRef[] },
): Promise<{ project: ProjectDoc }> {
  return apiFetch<{ project: ProjectDoc }>(
    `/projects/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/**
 * DELETE /projects/:id — удалить проект. Бэк отвечает 409 (ApiError), если это
 * последний или дефолтный проект — вызывающий код показывает понятный тост.
 */
export function deleteProject(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** POST /projects/:id/activate — сделать проект активным (скоуп всей панели). */
export function activateProject(id: string): Promise<{ project: ProjectDoc }> {
  return apiFetch<{ project: ProjectDoc }>(
    `/projects/${encodeURIComponent(id)}/activate`,
    { method: "POST" },
  );
}

// ── Цели проекта ─────────────────────────────────────────────────────────────

/**
 * POST /projects/:id/targets — добавить (без `body.id`) или обновить
 * (с `body.id`) цель. Опциональные пустые поля не отправляем.
 *
 * @param projectId Id проекта.
 * @param body Поля цели (см. TargetInput). Наличие `id` переключает add↔update.
 */
export function saveTarget(
  projectId: string,
  body: TargetInput,
): Promise<{ project: ProjectDoc }> {
  return apiFetch<{ project: ProjectDoc }>(
    `/projects/${encodeURIComponent(projectId)}/targets`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

/** DELETE /projects/:id/targets/:targetId — удалить цель проекта. */
export function deleteTarget(
  projectId: string,
  targetId: string,
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/targets/${encodeURIComponent(targetId)}`,
    { method: "DELETE" },
  );
}

/** POST /projects/:id/targets/:targetId/activate — сделать цель активной в проекте. */
export function activateTarget(
  projectId: string,
  targetId: string,
): Promise<{ project: ProjectDoc }> {
  return apiFetch<{ project: ProjectDoc }>(
    `/projects/${encodeURIComponent(projectId)}/targets/${encodeURIComponent(targetId)}/activate`,
    { method: "POST" },
  );
}

// ── Источник логов цели (задача #42) ────────────────────────────────────────

/**
 * PUT /projects/:id/targets/:targetId/log-source — задать конфиг источника
 * логов конкретной цели. Отдельная ручка от общего upsert цели
 * (`saveTarget`/`POST /targets`) — редактируется независимо, со своей
 * валидацией по провайдеру. Это ПОЛНАЯ перезапись конфига (бэк не мержит с
 * прежним значением) — вызывающий код должен каждый раз слать полный валидный
 * набор полей под выбранный провайдер, включая пароль для `grafana-loki`.
 */
export function setTargetLogSource(
  projectId: string,
  targetId: string,
  cfg: LogSourceConfig,
): Promise<{ project: ProjectDoc; target: TargetProfile }> {
  return apiFetch<{ project: ProjectDoc; target: TargetProfile }>(
    `/projects/${encodeURIComponent(projectId)}/targets/${encodeURIComponent(targetId)}/log-source`,
    { method: "PUT", body: JSON.stringify(cfg) },
  );
}

/**
 * DELETE /projects/:id/targets/:targetId/log-source — снять конфиг источника
 * логов цели: она возвращается к фолбэку на process-env, а не к какому-то
 * дефолтному провайдеру.
 */
export function clearTargetLogSource(
  projectId: string,
  targetId: string,
): Promise<{ project: ProjectDoc; target: TargetProfile }> {
  return apiFetch<{ project: ProjectDoc; target: TargetProfile }>(
    `/projects/${encodeURIComponent(projectId)}/targets/${encodeURIComponent(targetId)}/log-source`,
    { method: "DELETE" },
  );
}

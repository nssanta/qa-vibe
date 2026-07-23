import { ObjectId } from "mongodb";
import type { Store } from "./mongo.js";
import type { ProjectDoc, TargetProfile } from "./types.js";

/**
 * Фундамент мульти-проектности: проект держит НЕСКОЛЬКО {@link TargetProfile}
 * (адреса стенда), одна из которых активна; активный ПРОЕКТ — синглтон-
 * настройка (qa_db.settings, `_id:"active"`). Модуль даёт:
 *  - сид дефолтного проекта «maracuya» при первом обращении (то, что раньше
 *    было хардкодом BUILTIN в vault/gatewayTarget.ts, теперь данные);
 *  - резолв активного проекта/цели;
 *  - скоуп LIST-эндпоинтов по активному проекту (доки без projectId — старые
 *    данные — трактуются как принадлежащие ДЕФОЛТНОМУ проекту).
 *
 * Все резолверы, используемые ЧУЖИМИ (уже существующими) роутами/раннером
 * (probe-роут, Runner.enqueue, списки /runs и /custom-scenarios), нарочно
 * ЗАЩИЩЕНЫ try/catch: неполный тестовый стор-мок (без коллекций
 * projects/settings — таких много в уже существующих тестах) не должен
 * ронять вызывающий код — вместо этого просто «активного проекта нет»,
 * прежнее (до-проектное) поведение.
 */

/** Имя дефолтного проекта, сеемого автоматически при первом обращении. */
export const DEFAULT_PROJECT_NAME = "maracuya";

/**
 * Хардкод дефолтных стендов платформы (перенесено из vault/gatewayTarget.ts
 * BUILTIN — это была задача «де-хардкода»: теперь это ДАННЫЕ, которыми
 * сеется дефолтный проект, а не константа в коде).
 */
export const BUILTIN_GATEWAY_TARGETS: Record<
  string,
  { apiUrl: string; webUrl: string }
> = {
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

/** Порядок сида целей дефолтного проекта (dev — активна по умолчанию). */
const BUILTIN_ENV_ORDER = ["dev", "prod", "local"] as const;

/** Генерирует стабильный id цели в рамках проекта (не Mongo _id документа). */
export function newTargetId(): string {
  return new ObjectId().toHexString();
}

/**
 * Гарантирует наличие РОВНО ОДНОГО дефолтного проекта («maracuya», сеется с
 * целями из {@link BUILTIN_GATEWAY_TARGETS}, активная — dev). Идемпотентно:
 * повторные вызовы просто возвращают уже посеянный проект.
 *
 * @param store Store.
 * @returns Дефолтный проект (созданный либо уже существующий).
 */
export async function ensureDefaultProject(store: Store): Promise<ProjectDoc> {
  const existingDefault = await store.projects.findOne({ isDefault: true });
  if (existingDefault) return existingDefault as ProjectDoc;

  // Проектов вообще нет ни одного — сеем дефолтный.
  const anyProject = await store.projects.findOne({});
  if (!anyProject) {
    const targets: TargetProfile[] = BUILTIN_ENV_ORDER.map((env) => ({
      id: newTargetId(),
      name: env,
      env,
      webUrl: BUILTIN_GATEWAY_TARGETS[env]!.webUrl,
      apiUrl: BUILTIN_GATEWAY_TARGETS[env]!.apiUrl,
    }));
    const doc: ProjectDoc = {
      name: DEFAULT_PROJECT_NAME,
      createdAt: new Date(),
      targets,
      activeTargetId: targets[0]!.id, // dev
      isDefault: true,
    };
    const res = await store.projects.insertOne(doc);
    doc._id = res.insertedId;
    await store.settings.updateOne(
      { _id: "active" },
      { $set: { projectId: String(doc._id) } },
      { upsert: true },
    );
    return doc;
  }

  // Проекты есть, но ни один не помечен isDefault (старые данные/гонка) —
  // задним числом помечаем самый первый созданный, чтобы инвариант «есть
  // ровно один дефолтный проект» не нарушался.
  await store.projects.updateOne(
    { _id: anyProject._id },
    { $set: { isDefault: true } },
  );
  return { ...anyProject, isDefault: true } as ProjectDoc;
}

/**
 * Резолвит АКТИВНЫЙ проект: читает синглтон-настройку (`settings._id:"active"`)
 * и подставляет проект по её `projectId`; если настройки нет/указывает на
 * несуществующий проект — фолбэк на дефолтный (гарантированно сеется).
 *
 * @param store Store.
 * @returns Активный проект (никогда null — при отсутствии всего сеется дефолт).
 */
export async function getActiveProjectDoc(store: Store): Promise<ProjectDoc> {
  const def = await ensureDefaultProject(store);
  const setting = await store.settings.findOne({ _id: "active" });
  if (setting?.projectId && ObjectId.isValid(setting.projectId)) {
    const found = await store.projects.findOne({
      _id: new ObjectId(setting.projectId),
    });
    if (found) return found as ProjectDoc;
  }
  return def;
}

/**
 * Активный проект + его активная цель (для `GET /projects/active`).
 *
 * @param store Store.
 * @returns Проект и цель (target — null, если у проекта ещё нет ни одной цели).
 */
export async function getActiveProjectAndTarget(
  store: Store,
): Promise<{ project: ProjectDoc; target: TargetProfile | null }> {
  const project = await getActiveProjectDoc(store);
  const target =
    (project.targets ?? []).find((t) => t.id === project.activeTargetId) ??
    project.targets?.[0] ??
    null;
  return { project, target };
}

/** Строковый id активного проекта. */
export async function getActiveProjectId(store: Store): Promise<string> {
  const project = await getActiveProjectDoc(store);
  return String(project._id);
}

/** Строковый id дефолтного проекта (сеет его при необходимости). */
export async function getDefaultProjectId(store: Store): Promise<string> {
  const project = await ensureDefaultProject(store);
  return String(project._id);
}

/**
 * Резолвит id активного и дефолтного проекта для скоупа LIST-эндпоинтов.
 * Возвращает `null`, если стор не поддерживает проекты (неполный тестовый
 * мок без коллекций projects/settings, либо иная ошибка резолва) — вызывающий
 * в этом случае просто не скоупит (прежнее, до-проектное поведение).
 *
 * @param store Store.
 */
export async function resolveProjectScope(
  store: Store,
): Promise<{ activeProjectId: string; defaultProjectId: string } | null> {
  try {
    const def = await ensureDefaultProject(store);
    const active = await getActiveProjectDoc(store);
    return {
      activeProjectId: String(active._id),
      defaultProjectId: String(def._id),
    };
  } catch {
    return null;
  }
}

/**
 * Строит Mongo-фильтр «документ принадлежит активному проекту» для
 * LIST-эндпоинтов. Документы БЕЗ `projectId` (старые данные, заведённые до
 * введения проектов) считаются принадлежащими ДЕФОЛТНОМУ проекту — поэтому
 * они попадают в выдачу, только пока активен именно дефолтный проект.
 *
 * @param activeProjectId  Id активного проекта.
 * @param defaultProjectId Id дефолтного проекта.
 */
export function projectScopeFilter(
  activeProjectId: string,
  defaultProjectId: string,
): Record<string, unknown> {
  if (activeProjectId === defaultProjectId) {
    return {
      $or: [{ projectId: activeProjectId }, { projectId: { $exists: false } }],
    };
  }
  return { projectId: activeProjectId };
}

/**
 * Готовый фильтр для `find()` LIST-эндпоинтов: скоуп по активному проекту,
 * либо `{}` (без скоупа), если проекты в этом сторе недоступны/не сконфигурены.
 *
 * @param store Store.
 */
export async function activeProjectListFilter(
  store: Store,
): Promise<Record<string, unknown>> {
  const scope = await resolveProjectScope(store);
  return scope
    ? projectScopeFilter(scope.activeProjectId, scope.defaultProjectId)
    : {};
}

/**
 * Предикат «документ принадлежит активному проекту» (для точечных проверок
 * вне Mongo-запроса; для LIST-эндпоинтов используйте {@link projectScopeFilter}).
 */
export function belongsToActiveProject(
  doc: { projectId?: string },
  activeProjectId: string,
  defaultProjectId: string,
): boolean {
  return doc.projectId
    ? doc.projectId === activeProjectId
    : activeProjectId === defaultProjectId;
}

/**
 * Штамп `{projectId}` активного проекта для документов, создаваемых
 * RunDoc/CustomScenarioDoc/ScenarioGroupDoc. Молча отдаёт `{}`, если активный
 * проект не резолвится (неполный тестовый стор) — создание документа не
 * ломается, просто без штампа (== прежнее до-проектное поведение).
 *
 * @param store Store.
 */
export async function activeProjectStamp(
  store: Store,
): Promise<{ projectId?: string }> {
  try {
    return { projectId: await getActiveProjectId(store) };
  } catch {
    return {};
  }
}

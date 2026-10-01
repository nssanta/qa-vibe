import { ObjectId } from "mongodb";
import type { Store } from "./mongo.js";
import type {
  ExecutionTargetSnapshot,
  ProjectDoc,
  TargetProfile,
} from "./types.js";

/**
 * Фундамент мульти-проектности: проект держит НЕСКОЛЬКО {@link TargetProfile}
 * (адреса стенда), одна из которых активна; активный ПРОЕКТ — синглтон-
 * настройка (qa_db.settings, `_id:"active"`). Модуль даёт:
 *  - сид нейтрального дефолтного проекта при первом обращении;
 *  - резолв активного проекта/цели;
 *  - скоуп LIST-эндпоинтов по активному проекту (доки без projectId — старые
 *    данные — трактуются как принадлежащие ДЕФОЛТНОМУ проекту).
 *
 * Все резолверы, используемые ЧУЖИМИ (уже существующими) роутами/раннером
 * (Runner.enqueue, списки /runs и /custom-scenarios), нарочно
 * УСТОЙЧИВЫ к неполному тестовому стор-мок (без коллекций projects/settings —
 * таких немало в уже существующих тестах): явная проверка
 * {@link hasProjectSupport} на входе — вместо результата просто «активного
 * проекта нет», прежнее (до-проектное) поведение. РЕАЛЬНЫЕ ошибки (напр.
 * транзиентный сбой драйвера Mongo) при этом НЕ глотаются — раньше здесь был
 * широкий `try/catch`, маскировавший такие ошибки тем же фолбэком, что и
 * «стор без проектов» (см. код-ревью FIX3); теперь он пробрасывается
 * вызывающему.
 */

/** Имя нейтрального проекта, сеемого автоматически при первом обращении. */
export const DEFAULT_PROJECT_NAME = "Мой первый проект";

/** Stable marker for the neutral initial workspace. */
export const NEUTRAL_DEFAULT_PROJECT_SEED = "neutral-default-v1";

/** Legacy production targets remain live until explicitly classified otherwise. */
export function targetRiskClass(
  target: Pick<TargetProfile, "env" | "riskClass">,
): "safe" | "live" {
  return target.riskClass ?? (target.env === "prod" ? "live" : "safe");
}

/** Capture executable target fields only; log-source credentials never enter runs. */
export function snapshotTarget(target: TargetProfile): ExecutionTargetSnapshot {
  return {
    id: target.id,
    name: target.name,
    env: target.env,
    webUrl: target.webUrl,
    riskClass: targetRiskClass(target),
    ...(target.allowedOrigins
      ? { allowedOrigins: [...target.allowedOrigins] }
      : {}),
    ...(target.apiUrl ? { apiUrl: target.apiUrl } : {}),
    ...(target.adminUrl ? { adminUrl: target.adminUrl } : {}),
    ...(target.endpoints ? { endpoints: { ...target.endpoints } } : {}),
    ...(target.sessionCookieName
      ? { sessionCookieName: target.sessionCookieName }
      : {}),
    ...(target.sessionCookieDomain
      ? { sessionCookieDomain: target.sessionCookieDomain }
      : {}),
  };
}

/** Генерирует стабильный id цели в рамках проекта (не Mongo _id документа). */
export function newTargetId(): string {
  return new ObjectId().toHexString();
}

/**
 * Признак ошибки нарушения уникального индекса Mongo (E11000/code 11000).
 * Используется, чтобы отличить ОЖИДАЕМУЮ гонку на partial-unique индексе
 * `{isDefault:1}` (см. mongo.ts connect()) от прочих ошибок драйвера —
 * последние не глотаем (см. {@link ensureDefaultProject}).
 *
 * Экспортируется: тот же признак нужен и вне модуля проектов — см. код-ревью
 * FIX8 (гонка `POST /ai/diagnose` на уникальном индексе `{runSeq,testId}`,
 * `http/api.ts`), чтобы не дублировать одну и ту же проверку `code:11000`.
 */
export function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === 11000
  );
}

/**
 * Признак того, что стор ВООБЩЕ поддерживает проекты — есть коллекции
 * `projects`/`settings`. В реальном {@link Store} они есть всегда (обычные
 * геттеры); отсутствуют только у НЕПОЛНЫХ тестовых стор-моков (их немало в
 * уже существующих тестах, где store — голый объект с частью коллекций).
 * Используется, чтобы отличить «стор не поддерживает проекты» (no-op,
 * прежнее до-проектное поведение) от РЕАЛЬНОЙ ошибки Mongo (см. код-ревью
 * FIX3: широкий try/catch маскировал транзиентные сбои драйвера) —
 * последнюю теперь НЕ глотаем, даём пробросить вызывающему.
 */
function hasProjectSupport(store: Store): boolean {
  return (
    (store as { projects?: unknown }).projects !== undefined &&
    (store as { settings?: unknown }).settings !== undefined
  );
}

/**
 * Гарантирует наличие РОВНО ОДНОГО нейтрального дефолтного проекта. На чистой
 * БД он пустой: без цели, аккаунтов и продуктовых e2e-наборов. Существующие
 * проекты сохраняют свои ObjectId, цели и точные версии пакетов.
 *
 * @param store Store.
 * @returns Дефолтный проект (созданный либо уже существующий).
 */
export async function ensureDefaultProject(store: Store): Promise<ProjectDoc> {
  const existingDefault = await store.projects.findOne({ isDefault: true });
  // Preserve existing project identities, targets and pack versions. Retired
  // packs remain unavailable; startup never substitutes the demonstration pack.
  if (existingDefault) return existingDefault as ProjectDoc;

  // Проектов вообще нет ни одного — сеем нейтральный дефолт.
  const anyProject = await store.projects.findOne({});
  if (!anyProject) {
    const doc = newNeutralDefaultProject(true);
    try {
      const res = await store.projects.insertOne(doc);
      doc._id = res.insertedId;
      await store.settings.updateOne(
        { _id: "active" },
        { $set: { projectId: String(doc._id) } },
        { upsert: true },
      );
      return doc;
    } catch (err) {
      // Гонка параллельных первых запросов к сиду (см. код-ревью FIX1, HIGH):
      // сюда могли одновременно дойти два вызова, оба увидевшие «дефолта нет».
      // Partial-unique индекс {isDefault:1} (см. mongo.ts connect()) не даст
      // вставить второй — ловим ИМЕННО duplicate key и отдаём тот, что успел
      // вставиться первым, вместо падения/второго дефолта. Любая ДРУГАЯ
      // ошибка — не наш случай, пробрасываем дальше.
      if (!isDuplicateKeyError(err)) throw err;
      const winner = await store.projects.findOne({ isDefault: true });
      if (winner) return winner as ProjectDoc;
      throw err;
    }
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

/** Creates a blank generic project; product targets and packs are never seeded. */
function newNeutralDefaultProject(isDefault: boolean): ProjectDoc {
  return {
    name: DEFAULT_PROJECT_NAME,
    createdAt: new Date(),
    targets: [],
    packRefs: [{ id: "generic-web", version: "1" }],
    bootstrap: NEUTRAL_DEFAULT_PROJECT_SEED,
    ...(isDefault ? { isDefault: true } : {}),
  };
}

/**
 * Дедуп-миграция дублей `isDefault:true` (см. код-ревью FIX1, HIGH): старый
 * код сеял дефолтный проект лениво на первом запросе, check-then-act БЕЗ
 * блокировки и БЕЗ уникального индекса — параллельные первые запросы панели
 * могли создать 2+ проекта с `isDefault:true`. Тогда {@link projectScopeFilter}
 * мог взять `activeProjectId` ≠ фактический дефолт, и старые доки без
 * `projectId` (трактуемые как принадлежащие ИМЕННО дефолтному проекту)
 * пропадали бы из списков.
 *
 * Схлопывает дубли к ОДНОМУ дефолту: победитель — проект, на который
 * указывает синглтон-настройка `settings._id:"active"` (если он сам среди
 * дублей с `isDefault:true`), иначе — самый ранний по `createdAt` (при
 * равенстве — по `_id`, для детерминизма). У проигравших снимается флаг
 * `isDefault`.
 *
 * ВЫЗЫВАТЬ ДО создания partial-unique индекса `{isDefault:1}` (см.
 * mongo.ts connect()) — порядок важен: индекс на уже дублирующихся данных
 * упадёт с E11000.
 *
 * @param store Store.
 * @returns Число обезличенных дублей (0, если дублей не было/был только 1).
 */
export async function dedupeDefaultProjects(store: Store): Promise<number> {
  const defaults = await store.projects.find({ isDefault: true }).toArray();
  if (defaults.length <= 1) return 0;

  const activeSetting = await store.settings.findOne({ _id: "active" });
  const pinned = activeSetting?.projectId
    ? defaults.find((p) => String(p._id) === activeSetting.projectId)
    : undefined;
  const winner =
    pinned ??
    [...defaults].sort((a, b) => {
      const at = a.createdAt?.getTime?.() ?? 0;
      const bt = b.createdAt?.getTime?.() ?? 0;
      return at !== bt ? at - bt : String(a._id).localeCompare(String(b._id));
    })[0]!;

  const loserIds = defaults
    .filter((p) => String(p._id) !== String(winner._id))
    .map((p) => p._id)
    .filter((id): id is NonNullable<typeof id> => id != null);
  if (loserIds.length === 0) return 0;

  await store.projects.updateMany(
    { _id: { $in: loserIds } },
    { $unset: { isDefault: "" } },
  );
  return loserIds.length;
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
 * Одноразово относит legacy-папки каталога без `projectId` к дефолтному
 * проекту. Вызывается из {@link Store.connect} ДО замены старого глобального
 * индекса `{name:1}` на `{projectId:1,name:1}`: пока старый индекс существует,
 * одинаковых имён среди существующих папок быть не может, поэтому backfill не
 * теряет и не переименовывает данные.
 *
 * Неполный тестовый store намеренно оставляем без миграции: он поддерживает
 * прежнее поведение роутов, где project scope — no-op.
 */
export async function migrateLegacyCatalogGroupsToDefaultProject(
  store: Store,
): Promise<number> {
  if (
    !hasProjectSupport(store) ||
    !(store as { catalogGroups?: unknown }).catalogGroups
  ) {
    return 0;
  }
  const hasLegacyFolder = await store.catalogGroups.findOne({
    projectId: { $exists: false },
  });
  // Не создаём дефолтный проект раньше времени на совершенно новой БД:
  // он понадобится ровно тогда, когда есть что мигрировать.
  if (!hasLegacyFolder) return 0;
  const defaultProjectId = await getDefaultProjectId(store);
  const result = await store.catalogGroups.updateMany(
    { projectId: { $exists: false } },
    { $set: { projectId: defaultProjectId } },
  );
  return result.modifiedCount;
}

/**
 * Резолвит id активного и дефолтного проекта для скоупа LIST-эндпоинтов.
 * Возвращает `null`, ТОЛЬКО если стор в принципе не поддерживает проекты
 * (неполный тестовый мок без коллекций projects/settings, см.
 * {@link hasProjectSupport}) — вызывающий в этом случае просто не скоупит
 * (прежнее, до-проектное поведение).
 *
 * ВАЖНО (см. код-ревью FIX3, MEDIUM): реальные ошибки (напр. транзиентный
 * сбой драйвера Mongo) здесь НЕ глотаются — пробрасываются вызывающему.
 * Раньше широкий `try/catch` маскировал такие ошибки тем же `null`, что и
 * «стор без проектов» — прогон/список рисковал молча уехать без скоупа
 * (или, что хуже, отработать под неверным проектом) вместо явного отказа.
 *
 * @param store Store.
 */
export async function resolveProjectScope(
  store: Store,
): Promise<{ activeProjectId: string; defaultProjectId: string } | null> {
  if (!hasProjectSupport(store)) return null;
  const def = await ensureDefaultProject(store);
  const active = await getActiveProjectDoc(store);
  return {
    activeProjectId: String(active._id),
    defaultProjectId: String(def._id),
  };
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
 * RunDoc/CustomScenarioDoc/ScenarioGroupDoc. Молча отдаёт `{}`, ТОЛЬКО если
 * стор в принципе не поддерживает проекты (неполный тестовый стор, см.
 * {@link hasProjectSupport}) — создание документа не ломается, просто без
 * штампа (== прежнее до-проектное поведение).
 *
 * ВАЖНО (см. код-ревью FIX3, MEDIUM): реальные ошибки Mongo здесь НЕ
 * глотаются — пробрасываются вызывающему (см. {@link resolveProjectScope}).
 *
 * @param store Store.
 */
export async function activeProjectStamp(
  store: Store,
): Promise<{ projectId?: string }> {
  if (!hasProjectSupport(store)) return {};
  return { projectId: await getActiveProjectId(store) };
}

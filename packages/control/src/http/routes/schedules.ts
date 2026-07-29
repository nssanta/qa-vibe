import { Router } from "express";
import { ObjectId } from "mongodb";
import cron from "node-cron";
import type { Store } from "../../store/mongo.js";
import type {
  ExecutionContext,
  ScheduleDoc,
  RunBrowserState,
  VaultRole,
} from "../../store/types.js";
import type { ScheduleManager } from "../../schedules/manager.js";
import {
  activeProjectListFilter,
  getActiveProjectDoc,
} from "../../store/projects.js";

/** Тело создания/обновления расписания. */
interface ScheduleInput {
  name?: string;
  cron?: string;
  suite?: string;
  env?: string;
  scenarios?: unknown;
  accountId?: string;
  accountRole?: VaultRole;
  sessionName?: string;
  browserProfile?: string;
  browserState?: RunBrowserState;
  enabled?: boolean;
  webhookUrl?: string;
}

/**
 * Валидирует и нормализует тело расписания.
 *
 * @param body Сырое тело запроса.
 * @returns Нормализованные поля либо строка-ошибка валидации.
 */
function validateInput(body: ScheduleInput):
  | { error: string }
  | {
      name: string;
      cron: string;
      env: string;
      suite?: string;
      scenarios?: string[];
      accountId?: string;
      accountRole?: VaultRole;
      sessionName?: string;
      browserProfile?: string;
      browserState?: RunBrowserState;
      enabled: boolean;
      webhookUrl?: string;
    } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return { error: "name обязателен" };
  if (typeof body.cron !== "string" || !cron.validate(body.cron)) {
    return { error: "cron обязателен и должен быть валидным cron-выражением" };
  }
  const env = typeof body.env === "string" ? body.env.trim() : "";
  if (!env) return { error: "env обязателен" };
  const scenarios = Array.isArray(body.scenarios)
    ? body.scenarios.filter(
        (s): s is string => typeof s === "string" && s.trim() !== "",
      )
    : [];
  const suite = typeof body.suite === "string" ? body.suite.trim() : "";
  if (!suite && scenarios.length === 0) {
    return { error: "нужен suite или непустой список scenarios" };
  }
  return {
    name,
    cron: body.cron,
    env,
    ...(suite ? { suite } : {}),
    ...(scenarios.length > 0 ? { scenarios } : {}),
    ...(body.accountId ? { accountId: body.accountId } : {}),
    ...(body.accountRole ? { accountRole: body.accountRole } : {}),
    ...(body.sessionName !== undefined
      ? { sessionName: body.sessionName }
      : {}),
    ...(body.browserProfile ? { browserProfile: body.browserProfile } : {}),
    ...(body.browserState ? { browserState: body.browserState } : {}),
    enabled: body.enabled !== false,
    ...(body.webhookUrl ? { webhookUrl: body.webhookUrl } : {}),
  };
}

/**
 * CRUD расписаний автозапуска прогонов (`/schedules`).
 *
 * После любой мутации перерегистрирует расписание в переданном
 * {@link ScheduleManager} (если он задан) — так cron-задачи всегда в синхроне с
 * БД без рестарта сервиса.
 *
 * @param deps store + опциональный менеджер крона.
 * @returns Router с ручками /schedules.
 */
export function schedulesRouter(deps: {
  store: Store;
  scheduleManager?: ScheduleManager;
}): Router {
  const r = Router();

  r.get("/schedules", async (_req, res) => {
    const scope = await activeProjectListFilter(deps.store);
    const schedules = await deps.store.schedules
      .find(scope)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ schedules });
  });

  r.post("/schedules", async (req, res) => {
    const parsed = validateInput(req.body as ScheduleInput);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const now = new Date();
    let projectId: string | undefined;
    let executionContext: ExecutionContext | undefined;
    // Старые embedded-клиенты и узкие тестовые Store могут не иметь project
    // collections. Для них сохраняем legacy-документ; полный control-plane
    // всегда фиксирует неизменяемый project/target snapshot.
    if (deps.store.projects && deps.store.settings) {
      const project = await getActiveProjectDoc(deps.store);
      const target =
        project.targets.find((candidate) => candidate.env === parsed.env) ??
        project.targets.find(
          (candidate) => candidate.id === project.activeTargetId,
        );
      if (!project._id || !target) {
        res.status(400).json({
          error: `У активного проекта нет цели для окружения ${parsed.env}`,
        });
        return;
      }
      projectId = String(project._id);
      executionContext = {
        projectId,
        targetId: target.id,
        target: {
          id: target.id,
          name: target.name,
          env: target.env,
          webUrl: target.webUrl,
          ...(target.apiUrl ? { apiUrl: target.apiUrl } : {}),
          ...(target.adminUrl ? { adminUrl: target.adminUrl } : {}),
          ...(target.endpoints ? { endpoints: { ...target.endpoints } } : {}),
          ...(target.sessionCookieName
            ? { sessionCookieName: target.sessionCookieName }
            : {}),
          ...(target.sessionCookieDomain
            ? { sessionCookieDomain: target.sessionCookieDomain }
            : {}),
        },
        packRefs:
          project.packRefs && project.packRefs.length > 0
            ? project.packRefs.map((ref) => ({ ...ref }))
            : [{ id: "generic-web", version: "1" }],
        ...(parsed.accountId ? { accountId: parsed.accountId } : {}),
        ...(parsed.accountRole ? { accountRole: parsed.accountRole } : {}),
        ...(parsed.sessionName !== undefined
          ? { sessionName: parsed.sessionName }
          : {}),
        ...(parsed.browserProfile
          ? { browserProfile: parsed.browserProfile }
          : {}),
        safetyMode: "safe",
      };
    }
    const doc: ScheduleDoc = {
      ...parsed,
      ...(projectId ? { projectId } : {}),
      ...(executionContext ? { executionContext } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const result = await deps.store.schedules.insertOne(doc);
    doc._id = result.insertedId;
    deps.scheduleManager?.register(doc);
    res.status(201).json({ schedule: doc });
  });

  r.put("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const scope = await activeProjectListFilter(deps.store);
    const existing = await deps.store.schedules.findOne({ _id, ...scope });
    if (!existing) {
      res.status(404).json({ error: "schedule not found" });
      return;
    }
    // PUT — частичное обновление: мержим присланные поля ПОВЕРХ существующего
    // документа, а не заменяем целиком. Без этого быстрый тумблер enabled (шлёт
    // только `{enabled}`) всегда валился бы на «name обязателен», а правка через
    // форму (которая не знает про scenarios/accountId/browserState) молча
    // затирала бы эти поля дефолтами.
    const body = (req.body ?? {}) as ScheduleInput;
    const merged: ScheduleInput = {
      name: body.name ?? existing.name,
      cron: body.cron ?? existing.cron,
      suite: body.suite ?? existing.suite,
      env: body.env ?? existing.env,
      scenarios: body.scenarios ?? existing.scenarios,
      accountId: body.accountId ?? existing.accountId,
      accountRole: body.accountRole ?? existing.accountRole,
      sessionName: body.sessionName ?? existing.sessionName,
      browserProfile: body.browserProfile ?? existing.browserProfile,
      browserState: body.browserState ?? existing.browserState,
      enabled: body.enabled ?? existing.enabled,
      webhookUrl: body.webhookUrl ?? existing.webhookUrl,
    };
    const parsed = validateInput(merged);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    let nextExecutionContext = existing.executionContext;
    if (deps.store.projects && deps.store.settings) {
      const project = await getActiveProjectDoc(deps.store);
      const target = project.targets.find(
        (candidate) => candidate.env === parsed.env,
      );
      if (!project._id || !target) {
        res.status(400).json({
          error: `У активного проекта нет цели для окружения ${parsed.env}`,
        });
        return;
      }
      nextExecutionContext = {
        projectId: String(project._id),
        targetId: target.id,
        target: {
          id: target.id,
          name: target.name,
          env: target.env,
          webUrl: target.webUrl,
          ...(target.apiUrl ? { apiUrl: target.apiUrl } : {}),
          ...(target.adminUrl ? { adminUrl: target.adminUrl } : {}),
          ...(target.endpoints ? { endpoints: { ...target.endpoints } } : {}),
          ...(target.sessionCookieName
            ? { sessionCookieName: target.sessionCookieName }
            : {}),
          ...(target.sessionCookieDomain
            ? { sessionCookieDomain: target.sessionCookieDomain }
            : {}),
        },
        packRefs:
          project.packRefs && project.packRefs.length > 0
            ? project.packRefs.map((ref) => ({ ...ref }))
            : [{ id: "generic-web", version: "1" }],
        ...(parsed.accountId ? { accountId: parsed.accountId } : {}),
        ...(parsed.accountRole ? { accountRole: parsed.accountRole } : {}),
        ...(parsed.sessionName !== undefined
          ? { sessionName: parsed.sessionName }
          : {}),
        ...(parsed.browserProfile
          ? { browserProfile: parsed.browserProfile }
          : {}),
        safetyMode: "safe",
      };
    }
    await deps.store.schedules.updateOne(
      { _id },
      {
        $set: {
          name: parsed.name,
          cron: parsed.cron,
          env: parsed.env,
          suite: parsed.suite ?? "",
          scenarios: parsed.scenarios ?? [],
          accountId: parsed.accountId ?? "",
          accountRole: parsed.accountRole,
          sessionName: parsed.sessionName ?? "",
          browserProfile: parsed.browserProfile ?? "",
          browserState: parsed.browserState ?? {},
          enabled: parsed.enabled,
          webhookUrl: parsed.webhookUrl ?? "",
          ...(nextExecutionContext
            ? { executionContext: nextExecutionContext }
            : {}),
          updatedAt: new Date(),
        },
      },
    );
    const updated = await deps.store.schedules.findOne({ _id });
    // Перерегистрируем (снимет старую задачу, поставит новую, если enabled).
    if (updated) deps.scheduleManager?.register(updated);
    res.json({ schedule: updated });
  });

  r.delete("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const scope = await activeProjectListFilter(deps.store);
    const result = await deps.store.schedules.deleteOne({ _id, ...scope });
    deps.scheduleManager?.unregister(String(_id));
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

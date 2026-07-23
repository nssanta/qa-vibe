import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type {
  CustomScenarioDoc,
  ProjectDoc,
  TargetProfile,
} from "../../store/types.js";
import {
  ensureDefaultProject,
  getActiveProjectAndTarget,
  newTargetId,
} from "../../store/projects.js";
import { SCENARIO_TEMPLATES } from "@qa/catalog";
import { uniqueCustomId } from "../api.js";
import { validateLogSourceConfig } from "../../observability/validateLogSourceConfig.js";

/**
 * CRUD «Проектов» + профилей целей (мульти-проектный фундамент — платформа
 * НЕ привязана к maracuya). Проект держит НЕСКОЛЬКО {@link TargetProfile}
 * (адреса стенда), одна из которых активна; активный ПРОЕКТ — синглтон-
 * настройка (см. store/projects.ts).
 *
 * Дефолтный проект «maracuya» сеется автоматически при первом обращении
 * (см. ensureDefaultProject) — этот роутер его не создаёт напрямую, только
 * гарантирует сид перед своими операциями (список/создание).
 *
 * @param deps store.
 * @returns Router с ручками /projects*.
 */
export function projectsRouter(deps: { store: Store }): Router {
  const r = Router();

  /**
   * Засеивает НОВЫЙ (не-дефолтный) проект галереей заготовок сценариев
   * («свежий проект = только шаблоны») — копирует SCENARIO_TEMPLATES в
   * custom_scenarios с projectId нового проекта. По образцу
   * `POST /scenario-templates/take`, но пачкой и сразу под проект.
   */
  async function seedProjectTemplates(
    store: Store,
    projectId: string,
  ): Promise<void> {
    const now = new Date();
    for (const tmpl of SCENARIO_TEMPLATES) {
      const id = await uniqueCustomId(store, tmpl.title);
      const doc: CustomScenarioDoc = {
        id,
        title: tmpl.title,
        description: tmpl.description,
        steps: tmpl.steps,
        suites: ["custom"],
        envPolicy: { dev: "full", prod: "full" },
        archived: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
        projectId,
      };
      // eslint-disable-next-line no-await-in-loop
      await store.customScenarios.insertOne(doc);
    }
  }

  // ── Активный проект (+ активная цель) ───────────────────────────────────
  r.get("/projects/active", async (_req, res) => {
    const { project, target } = await getActiveProjectAndTarget(deps.store);
    res.json({ project, target });
  });

  // ── CRUD проектов ────────────────────────────────────────────────────────
  r.get("/projects", async (_req, res) => {
    await ensureDefaultProject(deps.store);
    const projects = await deps.store.projects
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ projects });
  });

  r.post("/projects", async (req, res) => {
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    // Гарантируем базовый сид (дефолтный проект) ДО создания дополнительного —
    // так активная настройка всегда указывает на что-то валидное.
    await ensureDefaultProject(deps.store);
    const doc: ProjectDoc = {
      name: trimmed,
      ...(note ? { note } : {}),
      createdAt: new Date(),
      targets: [],
    };
    const result = await deps.store.projects.insertOne(doc);
    doc._id = result.insertedId;
    // Новый (не-дефолтный) проект — сразу засеиваем шаблонами галереи
    // (стартовая база «свежий проект = только шаблоны»).
    await seedProjectTemplates(deps.store, String(doc._id));
    res.status(201).json({ project: doc });
  });

  r.put("/projects/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.projects.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const { name, note } = req.body as { name?: string; note?: string };
    const update: Record<string, unknown> = {};
    if (name !== undefined) {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed) {
        res.status(400).json({ error: "name не может быть пустым" });
        return;
      }
      update.name = trimmed;
    }
    if (note !== undefined) update.note = note;
    if (Object.keys(update).length > 0) {
      await deps.store.projects.updateOne({ _id }, { $set: update });
    }
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: updated });
  });

  r.delete("/projects/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.projects.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    if (existing.isDefault) {
      res.status(409).json({ error: "нельзя удалить дефолтный проект" });
      return;
    }
    const total = await deps.store.projects.find().toArray();
    if (total.length <= 1) {
      res.status(409).json({ error: "нельзя удалить последний проект" });
      return;
    }
    await deps.store.projects.deleteOne({ _id });
    // Удаляемый проект был активным — переключаемся на дефолтный, чтобы
    // активная настройка не указывала в никуда.
    const activeSetting = await deps.store.settings.findOne({ _id: "active" });
    if (activeSetting?.projectId === String(_id)) {
      const def = await ensureDefaultProject(deps.store);
      await deps.store.settings.updateOne(
        { _id: "active" },
        { $set: { projectId: String(def._id) } },
        { upsert: true },
      );
    }
    res.json({ ok: true });
  });

  r.post("/projects/:id/activate", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    await deps.store.settings.updateOne(
      { _id: "active" },
      { $set: { projectId: String(_id) } },
      { upsert: true },
    );
    res.json({ ok: true, project });
  });

  // ── Профили целей проекта ────────────────────────────────────────────────
  r.post("/projects/:id/targets", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const body = req.body as Partial<TargetProfile> & { id?: string };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const env = typeof body.env === "string" ? body.env.trim() : "";
    const webUrl = typeof body.webUrl === "string" ? body.webUrl.trim() : "";
    const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : "";
    if (!name || !env || !webUrl || !apiUrl) {
      res.status(400).json({ error: "name, env, webUrl и apiUrl обязательны" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    // Body с `id` существующей цели ⇒ обновление на месте; иначе — новая цель.
    const existingIdx =
      typeof body.id === "string" && body.id !== ""
        ? targets.findIndex((t) => t.id === body.id)
        : -1;
    if (typeof body.id === "string" && body.id !== "" && existingIdx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const target: TargetProfile = {
      id: existingIdx >= 0 ? targets[existingIdx]!.id : newTargetId(),
      name,
      env,
      webUrl,
      apiUrl,
      ...(body.adminUrl ? { adminUrl: body.adminUrl } : {}),
      ...(body.sessionCookieName
        ? { sessionCookieName: body.sessionCookieName }
        : {}),
      ...(body.sessionCookieDomain
        ? { sessionCookieDomain: body.sessionCookieDomain }
        : {}),
      ...(body.note ? { note: body.note } : {}),
    };
    if (existingIdx >= 0) targets[existingIdx] = target;
    else targets.push(target);
    const update: Record<string, unknown> = { targets };
    // Первая цель проекта становится активной автоматически — иначе
    // резолверу (probe/раннер) нечего выбирать.
    if (!project.activeTargetId && targets.length === 1) {
      update.activeTargetId = target.id;
    }
    await deps.store.projects.updateOne({ _id }, { $set: update });
    const updated = await deps.store.projects.findOne({ _id });
    res.status(existingIdx >= 0 ? 200 : 201).json({ project: updated, target });
  });

  r.delete("/projects/:id/targets/:targetId", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const before = project.targets ?? [];
    const targets = before.filter((t) => t.id !== req.params.targetId);
    if (targets.length === before.length) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const update: Record<string, unknown> = { targets };
    if (project.activeTargetId === req.params.targetId) {
      // Активная цель удалена — переключаемся на первую оставшуюся (если
      // есть), иначе целей у проекта больше нет.
      update.activeTargetId = targets[0]?.id ?? "";
    }
    await deps.store.projects.updateOne({ _id }, { $set: update });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: updated });
  });

  // ── Log-source конфиг цели (задача #42, см. observability/*) ────────────
  // Отдельная ручка, а не поле в общем POST /targets: конфиг источника логов
  // редактируется независимо от адресов стенда (свой владелец фичи/момент
  // правки), и провалидировать его нужно ПО ПРОВАЙДЕРУ (см.
  // validateLogSourceConfig) — общий upsert выше этого не делает.
  r.put("/projects/:id/targets/:targetId/log-source", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    const idx = targets.findIndex((t) => t.id === req.params.targetId);
    if (idx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const parsed = validateLogSourceConfig(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    targets[idx] = { ...targets[idx]!, logSource: parsed.config };
    await deps.store.projects.updateOne({ _id }, { $set: { targets } });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: updated, target: targets[idx] });
  });

  // Удаление конфига — цель возвращается к фолбэку на process-env
  // (см. resolveLogSource.ts), а не к какому-то дефолтному провайдеру.
  r.delete("/projects/:id/targets/:targetId/log-source", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    const idx = targets.findIndex((t) => t.id === req.params.targetId);
    if (idx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const { logSource: _drop, ...rest } = targets[idx]!;
    targets[idx] = rest as TargetProfile;
    await deps.store.projects.updateOne({ _id }, { $set: { targets } });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: updated, target: targets[idx] });
  });

  r.post("/projects/:id/targets/:targetId/activate", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const target = (project.targets ?? []).find(
      (t) => t.id === req.params.targetId,
    );
    if (!target) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    await deps.store.projects.updateOne(
      { _id },
      { $set: { activeTargetId: target.id } },
    );
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: updated });
  });

  return r;
}

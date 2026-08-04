import { Router } from "express";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { CatalogGroupDoc, CustomScenarioDoc } from "../../store/types.js";
import { StepsSchema } from "@qa/catalog";
import { uniqueCustomId } from "../api.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
} from "../../store/projects.js";

/** Дефолтная «папка» кастомного сценария (когда вне пользовательских групп). */
const DEFAULT_GROUP = "custom";

/**
 * Пользовательские папки (группы) каталога + перемещение/копирование сценариев.
 *
 * Модель: «папка» кастомного сценария выражается его полем `suites[]`. Группа —
 * запись в `catalog_groups` (свободное имя) либо любой свободный лейбл. Move
 * задаёт сценарию ровно одну группу (заменяет `suites`); `null` — возврат в
 * дефолтную папку `custom`.
 *
 * @param deps store + путь к catalog.json (для copy-builtin).
 * @returns Router с ручками /catalog-groups*.
 */
export function catalogGroupsRouter(deps: {
  store: Store;
  catalogPath: string;
}): Router {
  const r = Router();

  /** Точечные операции с папкой всегда ограничены активным проектом. */
  const scopedGroupFilter = async (
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => ({
    ...filter,
    ...(await activeProjectListFilter(deps.store)),
  });

  // ── CRUD групп ──────────────────────────────────────────────────────────
  r.get("/catalog-groups", async (_req, res) => {
    const scopeFilter = await activeProjectListFilter(deps.store);
    const groups = await deps.store.catalogGroups
      .find(scopeFilter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ groups });
  });

  r.post("/catalog-groups", async (req, res) => {
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    // Уникальность по name только в активном проекте (compound-индекс в
    // Mongo). Другой проект может завести папку с тем же названием.
    if (
      await deps.store.catalogGroups.findOne(
        await scopedGroupFilter({ name: trimmed }),
      )
    ) {
      res.status(409).json({ error: "группа с таким name уже существует" });
      return;
    }
    const doc: CatalogGroupDoc = {
      name: trimmed,
      ...(note ? { note } : {}),
      createdAt: new Date(),
      ...(await activeProjectStamp(deps.store)),
    };
    const result = await deps.store.catalogGroups.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ group: doc });
  });

  r.put("/catalog-groups/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    const scoped = await scopedGroupFilter({ _id });
    const existing = await deps.store.catalogGroups.findOne(scoped);
    if (!existing) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    // Конфликт имени с ДРУГОЙ группой.
    const clash = await deps.store.catalogGroups.findOne(
      await scopedGroupFilter({ name: trimmed }),
    );
    if (clash && String(clash._id) !== String(_id)) {
      res.status(409).json({ error: "группа с таким name уже существует" });
      return;
    }
    await deps.store.catalogGroups.updateOne(scoped, {
      $set: { name: trimmed, note: note ?? "" },
    });
    const updated = await deps.store.catalogGroups.findOne(scoped);
    res.json({ group: updated });
  });

  r.delete("/catalog-groups/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const result = await deps.store.catalogGroups.deleteOne(
      await scopedGroupFilter({ _id: new ObjectId(req.params.id) }),
    );
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  // ── Перемещение кастомного сценария в группу ──────────────────────────────
  r.post("/catalog-groups/move", async (req, res) => {
    const { scenarioId, groupId, groupName } = req.body as {
      scenarioId?: string;
      groupId?: string | null;
      groupName?: string | null;
    };
    if (!scenarioId || !scenarioId.startsWith("custom.")) {
      res.status(400).json({
        error: "перемещать можно только кастомные сценарии (custom.*)",
      });
      return;
    }
    // Скоуп по активному проекту (см. код-ревью #18/#33): id глобально-уникален,
    // поэтому без скоупа можно было бы перекинуть ЧУЖОЙ (другого проекта) тест по
    // известному id. Легаси-доки без projectId видны под дефолтным проектом.
    const scenarioScope = await activeProjectListFilter(deps.store);
    const scenarioFilter = { id: scenarioId, ...scenarioScope };
    const scenario = await deps.store.customScenarios.findOne(scenarioFilter);
    if (!scenario) {
      res.status(404).json({ error: "custom scenario not found" });
      return;
    }
    // Резолвим целевую группу: groupId → имя из catalog_groups; groupName —
    // свободный лейбл; иначе (null/пусто) — возврат в дефолтную папку.
    let target: string = DEFAULT_GROUP;
    if (typeof groupId === "string" && groupId.trim() !== "") {
      if (!ObjectId.isValid(groupId)) {
        res.status(400).json({ error: "невалидный groupId" });
        return;
      }
      const group = await deps.store.catalogGroups.findOne({
        _id: new ObjectId(groupId),
        ...scenarioScope,
      });
      if (!group) {
        res.status(404).json({ error: "group not found" });
        return;
      }
      target = group.name;
    } else if (typeof groupName === "string" && groupName.trim() !== "") {
      target = groupName.trim();
    }
    await deps.store.customScenarios.updateOne(scenarioFilter, {
      $set: { suites: [target], updatedAt: new Date() },
    });
    const updated = await deps.store.customScenarios.findOne(scenarioFilter);
    res.json({ scenario: updated });
  });

  // ── Копия кастомного сценария (новый id) ──────────────────────────────────
  r.post("/catalog-groups/copy", async (req, res) => {
    const { scenarioId } = req.body as { scenarioId?: string };
    if (!scenarioId) {
      res.status(400).json({ error: "scenarioId обязателен" });
      return;
    }
    // Скоуп по активному проекту (см. код-ревью #18/#33) — копировать можно
    // только СВОЙ (текущего проекта) сценарий; id глобально-уникален.
    const src = await deps.store.customScenarios.findOne({
      id: scenarioId,
      ...(await activeProjectListFilter(deps.store)),
    });
    if (!src) {
      res.status(404).json({ error: "custom scenario not found" });
      return;
    }
    const title = `${src.title} (копия)`;
    const id = await uniqueCustomId(deps.store, title);
    const now = new Date();
    const doc: CustomScenarioDoc = {
      id,
      title,
      ...(src.description ? { description: src.description } : {}),
      steps: src.steps,
      suites: src.suites,
      envPolicy: src.envPolicy,
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    await deps.store.customScenarios.insertOne(doc);
    res.status(201).json({ scenario: doc });
  });

  // ── Копия built-in сценария «как custom» ──────────────────────────────────
  r.post("/catalog-groups/copy-builtin", async (req, res) => {
    const { scenarioId } = req.body as { scenarioId?: string };
    if (!scenarioId) {
      res.status(400).json({ error: "scenarioId обязателен" });
      return;
    }
    let catalog: {
      scenarios?: { id: string; title?: string; steps?: unknown }[];
    };
    try {
      catalog = JSON.parse(await readFile(resolve(deps.catalogPath), "utf8"));
    } catch (err) {
      res.status(500).json({ error: `catalog read failed: ${String(err)}` });
      return;
    }
    const src = (catalog.scenarios ?? []).find((s) => s.id === scenarioId);
    if (!src) {
      res.status(404).json({ error: "built-in сценарий не найден" });
      return;
    }
    // Встроенные (кодовые) сценарии описаны декларативно (checks), без
    // исполняемых шагов — скопировать «как custom» нельзя (нечего исполнять).
    const parsedSteps = StepsSchema.safeParse(src.steps);
    if (!parsedSteps.success) {
      res.status(400).json({
        error:
          "built-in сценарий не содержит исполняемых steps — копирование как custom невозможно",
      });
      return;
    }
    const title = `${src.title ?? scenarioId} (копия)`;
    const id = await uniqueCustomId(deps.store, title);
    const now = new Date();
    const doc: CustomScenarioDoc = {
      id,
      title,
      steps: parsedSteps.data,
      suites: [DEFAULT_GROUP],
      envPolicy: { dev: "full", prod: "safe" },
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    await deps.store.customScenarios.insertOne(doc);
    res.status(201).json({ scenario: doc });
  });

  return r;
}

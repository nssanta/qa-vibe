import { Router } from "express";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Store } from "../../store/mongo.js";
import type { ScenarioGroupDoc } from "../../store/types.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
} from "../../store/projects.js";

/** Слаг набора: латиница/цифры/дефис. */
const SLUG_RE = /^[a-z0-9-]+$/;

/**
 * Читает id сценариев из catalog.json (тот же файл, что читает GET /catalog) —
 * для валидации `scenarioIds` при создании/правке набора. Ошибку чтения не
 * бросаем наверх (пустой каталог означает, что валидными останутся только
 * `custom.*` id — не блокируем CRUD набора из-за временной недоступности файла).
 *
 * @param catalogPath Путь к catalog.json.
 * @returns Множество id встроенных сценариев.
 */
async function readCatalogIds(catalogPath: string): Promise<Set<string>> {
  try {
    const raw = JSON.parse(await readFile(resolve(catalogPath), "utf8")) as {
      scenarios?: { id: string }[];
    };
    return new Set((raw.scenarios ?? []).map((s) => s.id));
  } catch {
    return new Set();
  }
}

/**
 * Валидирует `scenarioIds` тела запроса: непустой массив строк, каждая —
 * либо кастомный сценарий (`custom.*`), либо существующий id из catalog.json.
 *
 * @param ids Сырое значение поля `scenarioIds` из тела запроса.
 * @param catalogIds Множество id встроенных сценариев (см. {@link readCatalogIds}).
 * @returns Текст ошибки или null, если валидно.
 */
function validateScenarioIds(
  ids: unknown,
  catalogIds: ReadonlySet<string>,
): string | null {
  if (!Array.isArray(ids) || ids.length === 0) {
    return "scenarioIds должен быть непустым массивом";
  }
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") {
      return "scenarioIds должен содержать только непустые строки";
    }
    if (!id.startsWith("custom.") && !catalogIds.has(id)) {
      return `сценарий "${id}" не найден в каталоге`;
    }
  }
  return null;
}

/**
 * CRUD именованных запускаемых наборов сценариев («Мои наборы»).
 *
 * В отличие от `catalogGroupsRouter` (папки для раскладки СВОИХ тестов по
 * каталогу), это плоский список id сценариев для запуска одной кнопкой —
 * панель шлёт его напрямую в `POST /runs` как `scenarios[]`.
 *
 * @param deps store + путь к catalog.json (для валидации scenarioIds).
 * @returns Router с ручками /groups*.
 */
export function scenarioGroupsRouter(deps: {
  store: Store;
  catalogPath: string;
}): Router {
  const r = Router();

  r.get("/groups", async (_req, res) => {
    // Скоуп по активному проекту (наборы без projectId — старые данные — видны
    // под ДЕФОЛТНЫМ проектом, см. store/projects.ts).
    const scopeFilter = await activeProjectListFilter(deps.store);
    const groups = await deps.store.scenarioGroups
      .find(scopeFilter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ groups });
  });

  r.post("/groups", async (req, res) => {
    const { name, title, scenarioIds } = req.body as {
      name?: string;
      title?: string;
      scenarioIds?: unknown;
    };
    const trimmedName = typeof name === "string" ? name.trim() : "";
    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    if (!SLUG_RE.test(trimmedName)) {
      res
        .status(400)
        .json({ error: "name должен быть слагом вида [a-z0-9-]+" });
      return;
    }
    if (trimmedTitle === "") {
      res.status(400).json({ error: "title обязателен" });
      return;
    }
    const catalogIds = await readCatalogIds(deps.catalogPath);
    const idsError = validateScenarioIds(scenarioIds, catalogIds);
    if (idsError) {
      res.status(400).json({ error: idsError });
      return;
    }
    if (await deps.store.scenarioGroups.findOne({ name: trimmedName })) {
      res.status(409).json({ error: "набор с таким name уже существует" });
      return;
    }
    const now = new Date();
    const doc: ScenarioGroupDoc = {
      name: trimmedName,
      title: trimmedTitle,
      scenarioIds: scenarioIds as string[],
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    const result = await deps.store.scenarioGroups.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ group: doc });
  });

  r.put("/groups/:name", async (req, res) => {
    const existing = await deps.store.scenarioGroups.findOne({
      name: req.params.name,
    });
    if (!existing) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    const { title, scenarioIds } = req.body as {
      title?: string;
      scenarioIds?: unknown;
    };
    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    if (trimmedTitle === "") {
      res.status(400).json({ error: "title обязателен" });
      return;
    }
    const catalogIds = await readCatalogIds(deps.catalogPath);
    const idsError = validateScenarioIds(scenarioIds, catalogIds);
    if (idsError) {
      res.status(400).json({ error: idsError });
      return;
    }
    await deps.store.scenarioGroups.updateOne(
      { name: req.params.name },
      {
        $set: {
          title: trimmedTitle,
          scenarioIds: scenarioIds as string[],
          updatedAt: new Date(),
        },
      },
    );
    const updated = await deps.store.scenarioGroups.findOne({
      name: req.params.name,
    });
    res.json({ group: updated });
  });

  r.delete("/groups/:name", async (req, res) => {
    const result = await deps.store.scenarioGroups.deleteOne({
      name: req.params.name,
    });
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

import { Router } from "express";
import type { Store } from "../../store/mongo.js";
import type { CustomScenarioDoc } from "../../store/types.js";
import { SCENARIO_TEMPLATES, stepsSchemaForPacks } from "@qa/catalog";
import { uniqueCustomId } from "../api.js";
import {
  activeProjectStamp,
  getActiveProjectDoc,
} from "../../store/projects.js";

/**
 * Галерея готовых заготовок сценариев («много заготовок» — @qa/catalog).
 *
 * Заготовка — статичный, зашитый в код образец сценария (см.
 * `packages/catalog/src/templates/gallery.ts`). Панель показывает галерею и
 * позволяет «взять как свой» — тогда заготовка копируется в редактируемый
 * custom-сценарий (аналогично /catalog-groups/copy для существующих custom).
 *
 * @param deps store (для создания custom-сценария из заготовки).
 * @returns Router с ручками /scenario-templates*.
 */
export function scenarioTemplatesRouter(deps: { store: Store }): Router {
  const r = Router();

  async function availableTemplates() {
    if (!deps.store.projects || !deps.store.settings) return SCENARIO_TEMPLATES;
    const project = await getActiveProjectDoc(deps.store);
    const refs = project.packRefs ?? [{ id: "generic-web", version: "1" }];
    const activePackIds = new Set(refs.map((ref) => ref.id));
    const schema = stepsSchemaForPacks(refs);
    return SCENARIO_TEMPLATES.filter(
      (template) =>
        activePackIds.has(template.packId) &&
        schema.safeParse(template.steps).success,
    );
  }

  r.get("/scenario-templates", async (_req, res) => {
    res.json({ templates: await availableTemplates() });
  });

  r.post("/scenario-templates/take", async (req, res) => {
    const { id } = req.body as { id?: string };
    const tmpl = (await availableTemplates()).find((t) => t.id === id);
    if (!tmpl) {
      res.status(404).json({ error: "заготовка не найдена" });
      return;
    }
    const scenarioId = await uniqueCustomId(deps.store, tmpl.title);
    const now = new Date();
    const doc: CustomScenarioDoc = {
      id: scenarioId,
      title: tmpl.title,
      description: tmpl.description,
      steps: tmpl.steps,
      suites: ["custom"],
      envPolicy: { dev: "full", prod: "full" },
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

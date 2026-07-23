import { Router } from "express";
import type { Store } from "../../store/mongo.js";
import type { CustomScenarioDoc } from "../../store/types.js";
import { SCENARIO_TEMPLATES } from "@qa/catalog";
import { uniqueCustomId } from "../api.js";
import { activeProjectStamp } from "../../store/projects.js";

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

  r.get("/scenario-templates", (_req, res) => {
    res.json({ templates: SCENARIO_TEMPLATES });
  });

  r.post("/scenario-templates/take", async (req, res) => {
    const { id } = req.body as { id?: string };
    const tmpl = SCENARIO_TEMPLATES.find((t) => t.id === id);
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

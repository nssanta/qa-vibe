import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { RunDoc, VisualBaselineDoc } from "../../store/types.js";
import { comparePng } from "../../visual/compare.js";
import { log } from "../../log.js";
import {
  activeProjectListFilter,
  projectScopeFilter,
  resolveProjectScope,
} from "../../store/projects.js";

/** Порог допуска доли отличий по умолчанию, если шаг не прислал свой maxDiffRatio. */
const DEFAULT_MAX_DIFF_RATIO = 0.05;

/**
 * Результат одной визуальной проверки прогона (встраивается в документ прогона
 * под полем `visualChecks`, отдаётся через GET /runs/:seq/visual).
 */
interface VisualCheckResult {
  /** Имя эталона (visual_check.name). */
  name: string;
  /** Доля отличающихся пикселей (0..1). */
  diffRatio: number;
  /** Прошла ли проверка (diffRatio <= maxDiffRatio). */
  passed: boolean;
  /** Применённый порог допуска. */
  maxDiffRatio: number;
  /** Эталона не было — текущий кадр сохранён как эталон (проверка засчитана). */
  baselineCreated?: boolean;
  /** Размеры кадра не совпали с эталоном (сравнение попиксельно невозможно). */
  dimsMismatch?: boolean;
  /** Пояснение (ошибка декодирования и т.п.). */
  note?: string;
  /** Момент проверки. */
  at: Date;
}

/**
 * Приём и хранение визуальных проверок (шаг `visual_check`).
 *
 * Контракт с e2e: `POST /internal/runs/:seq/visual` с телом
 * `{ name, dataBase64, runSeq, maxDiffRatio }` (см. e2e/src/templates/visualCheck.ts).
 * Эталон ищется по паре (name, env прогона): первый кадр становится эталоном,
 * последующие сравниваются с ним попиксельно (pixelmatch). Результат
 * (diffRatio/passed) встраивается в документ прогона для отчёта.
 *
 * @param deps store.
 * @returns Router с ручками визуальных проверок/эталонов.
 */
export function visualRouter(deps: { store: Store }): Router {
  const r = Router();

  /** User-facing reads follow the currently active project. */
  const scopedRun = async (seq: number): Promise<RunDoc | null> => {
    const scope = await activeProjectListFilter(deps.store);
    return deps.store.runs.findOne({ seq, ...scope });
  };

  /**
   * Internal visual reports must follow the run owner, not whichever project is
   * active when Playwright posts the screenshot.
   */
  const baselineScopeForRun = async (
    run: RunDoc,
  ): Promise<{ filter: Record<string, unknown>; projectId?: string }> => {
    const projectScope = await resolveProjectScope(deps.store);
    if (!projectScope) {
      return run.projectId
        ? { filter: { projectId: run.projectId }, projectId: run.projectId }
        : { filter: {} };
    }
    const projectId = run.projectId ?? projectScope.defaultProjectId;
    return {
      filter: projectScopeFilter(projectId, projectScope.defaultProjectId),
      projectId,
    };
  };

  // Приём скриншота от e2e и сравнение с эталоном (name+env прогона).
  r.post("/internal/runs/:seq/visual", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const { name, dataBase64, maxDiffRatio } = req.body as {
      name?: string;
      dataBase64?: string;
      maxDiffRatio?: number;
    };
    if (!name || typeof dataBase64 !== "string" || dataBase64 === "") {
      res.status(400).json({ error: "name и dataBase64 обязательны" });
      return;
    }
    const run = await deps.store.runs.findOne({ seq });
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const env = run.env;
    const baselineScope = await baselineScopeForRun(run);
    // Порог: значение шага, если валидное (0..1), иначе дефолт.
    const threshold =
      typeof maxDiffRatio === "number" && maxDiffRatio >= 0 && maxDiffRatio <= 1
        ? maxDiffRatio
        : DEFAULT_MAX_DIFF_RATIO;

    const now = new Date();
    const baseline = await deps.store.visualBaselines.findOne({
      name,
      env,
      ...baselineScope.filter,
    });

    let result: VisualCheckResult;
    if (!baseline) {
      // Первый кадр для (name, env) — сохраняем как эталон, проверку засчитываем.
      const doc: VisualBaselineDoc = {
        ...(baselineScope.projectId
          ? { projectId: baselineScope.projectId }
          : {}),
        name,
        env,
        dataBase64,
        createdAt: now,
        updatedAt: now,
      };
      await deps.store.visualBaselines.insertOne(doc);
      result = {
        name,
        diffRatio: 0,
        passed: true,
        maxDiffRatio: threshold,
        baselineCreated: true,
        at: now,
        note: "эталон отсутствовал — сохранён текущий кадр как эталон",
      };
    } else {
      try {
        const cmp = comparePng(baseline.dataBase64, dataBase64);
        result = {
          name,
          diffRatio: cmp.diffRatio,
          passed: cmp.diffRatio <= threshold,
          maxDiffRatio: threshold,
          at: now,
          ...(cmp.dimsMismatch
            ? {
                dimsMismatch: true,
                note: `размеры отличаются: эталон ${cmp.baselineDims.width}x${cmp.baselineDims.height}, кадр ${cmp.actualDims.width}x${cmp.actualDims.height}`,
              }
            : {}),
        };
      } catch (err) {
        // PNG не декодировался — проверку помечаем проваленной с пояснением.
        result = {
          name,
          diffRatio: 1,
          passed: false,
          maxDiffRatio: threshold,
          at: now,
          note: `не удалось декодировать PNG: ${String(err)}`,
        };
      }
    }

    // Встраиваем результат в документ прогона (для GET /runs/:seq/visual).
    await deps.store.runs.updateOne(
      { seq },
      { $push: { visualChecks: result } },
    );
    log.info("visual check", {
      seq,
      name,
      env,
      diffRatio: result.diffRatio,
      passed: result.passed,
      baselineCreated: result.baselineCreated === true,
    });
    res.json({ ok: true, result });
  });

  // Список эталонов (без тяжёлого base64-содержимого).
  r.get("/visual/baselines", async (_req, res) => {
    const scope = await activeProjectListFilter(deps.store);
    const baselines = await deps.store.visualBaselines
      .find(scope, { projection: { dataBase64: 0 } })
      .sort({ name: 1 })
      .toArray();
    res.json({ baselines });
  });

  // Удаление эталона: следующий кадр этого (name, env) снова станет эталоном.
  r.delete("/visual/baselines/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const scope = await activeProjectListFilter(deps.store);
    const result = await deps.store.visualBaselines.deleteOne({
      _id: new ObjectId(req.params.id),
      ...scope,
    });
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  // Результаты визуальных проверок конкретного прогона.
  r.get("/runs/:seq/visual", async (req, res) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) {
      res.status(400).json({ error: "невалидный seq" });
      return;
    }
    const run = await scopedRun(seq);
    if (!run) {
      res.status(404).json({ error: "run not found" });
      return;
    }
    const checks =
      (run as unknown as { visualChecks?: VisualCheckResult[] }).visualChecks ??
      [];
    res.json({ seq, checks });
  });

  return r;
}

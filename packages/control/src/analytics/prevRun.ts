import type { Store } from "../store/mongo.js";
import type { RunDoc } from "../store/types.js";
import { projectScopeFilter, resolveProjectScope } from "../store/projects.js";

/**
 * Статусы прогона, у которых есть осмысленный итоговый perTest. Экспортирован —
 * переиспользуется флаки-радаром (`GET /flaky` в http/api.ts): тот же фильтр
 * «завершённые прогоны», не только поиск предшественника.
 */
export const COMPLETED_STATUSES = ["passed", "failed"] as const;

/** Scope matching the owner of a run, including legacy runs owned by default. */
export async function runProjectScopeFilter(
  store: Store,
  run: Pick<RunDoc, "projectId">,
): Promise<Record<string, unknown>> {
  if (run.projectId) return { projectId: run.projectId };
  const scope = await resolveProjectScope(store);
  return scope
    ? projectScopeFilter(scope.defaultProjectId, scope.defaultProjectId)
    : { projectId: { $exists: false } };
}

/**
 * Ищет предыдущий completed-прогон той же suite+env (меньший seq, ближайший).
 *
 * Берём небольшой батч кандидатов по seq desc и фильтруем по seq в коде —
 * так проще (не нужен $lt по числовому полю ни в реальном Mongo-запросе,
 * ни в тестовом in-memory сторе).
 *
 * Вынесено из http/api.ts — используется и роутом `GET /runs/:seq/diff`,
 * и сборкой контекста LLM-диагноза (см. llm/diagnoseContext.ts), которой
 * нужно понять регресс это или давний баг.
 *
 * @param store Store.
 * @param run   Прогон, для которого ищем предшественника.
 * @returns Предыдущий прогон или null, если это первый прогон suite+env.
 */
export async function findPrevRun(
  store: Store,
  run: RunDoc,
): Promise<RunDoc | null> {
  const projectFilter = await runProjectScopeFilter(store, run);
  const candidates = await store.runs
    .find({
      suite: run.suite,
      env: run.env,
      status: { $in: COMPLETED_STATUSES },
      ...projectFilter,
    })
    .sort({ seq: -1 })
    .limit(20)
    .toArray();
  return candidates.find((r) => r.seq < run.seq) ?? null;
}

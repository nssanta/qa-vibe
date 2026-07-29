import type { Store } from "../store/mongo.js";
import type { RunDoc } from "../store/types.js";

/**
 * Статусы прогона, у которых есть осмысленный итоговый perTest. Экспортирован —
 * переиспользуется флаки-радаром (`GET /flaky` в http/api.ts): тот же фильтр
 * «завершённые прогоны», не только поиск предшественника.
 */
export const COMPLETED_STATUSES = ["passed", "failed"] as const;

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
  const candidates = await store.runs
    .find({
      suite: run.suite,
      env: run.env,
      status: { $in: COMPLETED_STATUSES },
      ...(run.projectId ? { projectId: run.projectId } : {}),
    })
    .sort({ seq: -1 })
    .limit(20)
    .toArray();
  return candidates.find((r) => r.seq < run.seq) ?? null;
}

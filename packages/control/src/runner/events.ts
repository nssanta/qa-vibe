import type { Store } from "../store/mongo.js";
import type { RunEvent, RunTestResult } from "../store/types.js";

/** Статусы теста, допустимые в событии test-end. */
const TEST_STATUSES: readonly RunTestResult["status"][] = [
  "passed",
  "failed",
  "skipped",
  "flaky",
  "timedOut",
  "interrupted",
];

/** Итог применения события (маппится на HTTP-код в роутере). */
export type ApplyEventResult = "ok" | "not-found" | "conflict";

/**
 * Валидирует «сырое» тело события прогресса.
 *
 * @param body Произвольный JSON из тела запроса.
 * @returns Разобранное событие или null, если структура невалидна.
 */
export function parseRunEvent(body: unknown): RunEvent | null {
  if (body === null || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  switch (b.type) {
    case "run-begin":
      return typeof b.total === "number" && Number.isFinite(b.total)
        ? { type: "run-begin", total: b.total }
        : null;
    case "test-begin":
      return typeof b.title === "string" && typeof b.project === "string"
        ? {
            type: "test-begin",
            title: b.title,
            project: b.project,
            ...(typeof b.scenarioId === "string"
              ? { scenarioId: b.scenarioId }
              : {}),
          }
        : null;
    case "test-end":
      if (
        typeof b.title !== "string" ||
        typeof b.project !== "string" ||
        typeof b.durationMs !== "number" ||
        !TEST_STATUSES.includes(b.status as RunTestResult["status"])
      ) {
        return null;
      }
      return {
        type: "test-end",
        title: b.title,
        project: b.project,
        status: b.status as RunTestResult["status"],
        durationMs: b.durationMs,
        ...(typeof b.scenarioId === "string"
          ? { scenarioId: b.scenarioId }
          : {}),
        ...(typeof b.error === "string" ? { error: b.error } : {}),
      };
    default:
      return null;
  }
}

/**
 * Атомарно применяет событие прогресса к RunDoc.
 *
 * `run-begin` → `$inc progress.total` (стадии складываются); `test-begin` →
 * `$set progress.current`; `test-end` → `$inc progress.done` + `$push perTest`
 * (с `$slice: -500`, чтобы не разрастаться при ретраях). Обновление
 * применяется только к прогону в статусе `running`.
 *
 * @param store Стор Mongo.
 * @param seq   Номер прогона (QA_RUN_SEQ).
 * @param event Валидированное событие.
 * @returns `ok` — применено; `not-found` — прогона нет (404);
 *          `conflict` — прогон не запущен/уже завершён (409).
 */
export async function applyRunEvent(
  store: Store,
  seq: number,
  event: RunEvent,
): Promise<ApplyEventResult> {
  const run = await store.runs.findOne({ seq });
  if (!run) return "not-found";
  if (run.status !== "running") return "conflict";

  switch (event.type) {
    case "run-begin":
      await store.runs.updateOne(
        { seq, status: "running" },
        { $inc: { "progress.total": event.total } },
      );
      return "ok";
    case "test-begin":
      await store.runs.updateOne(
        { seq, status: "running" },
        {
          $set: {
            "progress.current": {
              title: event.title,
              project: event.project,
              ...(event.scenarioId ? { scenarioId: event.scenarioId } : {}),
            },
          },
        },
      );
      return "ok";
    case "test-end": {
      const result: RunTestResult = {
        title: event.title,
        project: event.project,
        status: event.status,
        durationMs: event.durationMs,
        ...(event.scenarioId ? { scenarioId: event.scenarioId } : {}),
        ...(event.error ? { error: event.error } : {}),
      };
      await store.runs.updateOne(
        { seq, status: "running" },
        {
          $inc: { "progress.done": 1 },
          $push: { perTest: { $each: [result], $slice: -500 } },
        },
      );
      return "ok";
    }
  }
}

/**
 * Сборка богатого контекста для LLM-диагноза (см. `diagnose.ts`): ошибка/статус
 * из perTest, хвост журнала шагов (run_events) именно этого теста, сравнение
 * с прошлым прогоном той же suite+env (регресс vs давний баг), известная
 * проблема (known_issues), если тест уже помечен.
 *
 * Только запросы в Store — промпт/парсинг/вызов LLM остаются в diagnose.ts.
 */

import type { Store } from "../store/mongo.js";
import type { RunDoc, RunTestResult } from "../store/types.js";
import { isFailingStatus, testKey } from "../analytics/key.js";
import { findPrevRun } from "../analytics/prevRun.js";
import type {
  DiagnoseContext,
  DiagnoseRegression,
  DiagnoseStepEntry,
} from "./diagnose.js";

/** Сколько последних записей журнала шагов этого теста передавать модели. */
const STEPS_TAIL_LIMIT = 20;

/**
 * Тянет события журнала шагов (run_events) именно этого теста и возвращает
 * хвост последних {@link STEPS_TAIL_LIMIT} в хронологическом порядке.
 *
 * Два простых запроса (без `$or`, обе части — точное совпадение полей) —
 * так это остаётся работоспособным и на реальном Mongo, и на in-memory
 * тестовом сторе (см. `__tests__/fakeMongo.ts`, который `$or` не умеет).
 *
 * @param store Store.
 * @param seq   Номер прогона.
 * @param test  Тест (нужны только title/project — стабильные поля события).
 * @returns Хвост записей журнала (может быть пустым, если репортер не слал
 *          события для этого теста — например, старые прогоны без журнала).
 */
async function fetchStepsTail(
  store: Store,
  seq: number,
  test: Pick<RunTestResult, "title" | "project">,
): Promise<DiagnoseStepEntry[]> {
  // Фильтры — Record<string, unknown> (dot-notation по payload.*), как в
  // GET /runs/:seq/log (см. http/api.ts) — так же безопасно и для реального
  // Mongo, и для типизации.
  const testBeginEndFilter: Record<string, unknown> = {
    seq,
    type: { $in: ["test-begin", "test-end"] },
    "payload.title": test.title,
    "payload.project": test.project,
  };
  const stepEndFilter: Record<string, unknown> = {
    seq,
    type: "step-end",
    "payload.testTitle": test.title,
    "payload.project": test.project,
  };
  const [testEvents, stepEvents] = await Promise.all([
    store.runEvents.find(testBeginEndFilter).sort({ _id: 1 }).toArray(),
    store.runEvents.find(stepEndFilter).sort({ _id: 1 }).toArray(),
  ]);

  // Оба списка уже отсортированы по возрастанию _id — сливаем и досортировываем
  // (ObjectId.toString() монотонен с временем создания при фиксированной длине).
  const merged = [...testEvents, ...stepEvents].sort((a, b) =>
    String(a._id).localeCompare(String(b._id)),
  );

  return merged.slice(-STEPS_TAIL_LIMIT).map((d) => {
    const payload = d.payload;
    return {
      type: d.type,
      title: typeof payload.title === "string" ? payload.title : "",
      ...(typeof payload.category === "string"
        ? { category: payload.category }
        : {}),
      ...(typeof payload.error === "string" ? { error: payload.error } : {}),
    };
  });
}

/**
 * Классифицирует падение относительно прошлого прогона той же suite+env:
 * "regression" (было зелёным) / "longstanding" (падало и раньше) / "unknown"
 * (сравнивать не с чем).
 *
 * @param store  Store.
 * @param run    Текущий (только что завершённый) прогон.
 * @param testId Стабильный id теста (см. `testKey`).
 * @returns Классификация + seq прошлого прогона (если он был найден).
 */
async function detectRegression(
  store: Store,
  run: RunDoc,
  testId: string,
): Promise<DiagnoseRegression> {
  const prev = await findPrevRun(store, run);
  if (!prev) return { kind: "unknown" };
  const prevTest = (prev.perTest ?? []).find((t) => testKey(t) === testId);
  if (!prevTest) return { kind: "unknown", prevRunSeq: prev.seq };
  return {
    kind: isFailingStatus(prevTest.status) ? "longstanding" : "regression",
    prevRunSeq: prev.seq,
  };
}

/**
 * Собирает контекст для {@link diagnoseTest} по конкретному упавшему тесту
 * прогона: perTest error/status (из `test`), хвост run_events, диф с прошлым
 * прогоном, активную известную проблему (если есть).
 *
 * @param store Store.
 * @param run   Прогон (нужны seq/suite/env для диффа и журнала шагов).
 * @param test  Результат конкретного упавшего теста из `run.perTest`.
 * @returns Контекст, готовый для `diagnoseTest`.
 */
export async function buildDiagnoseContext(
  store: Store,
  run: RunDoc,
  test: RunTestResult,
): Promise<DiagnoseContext> {
  const testId = testKey(test);
  const [stepsTail, regression, knownIssues] = await Promise.all([
    fetchStepsTail(store, run.seq, test),
    detectRegression(store, run, testId),
    store.knownIssues
      .find({ testId, active: true })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray(),
  ]);
  const knownIssue = knownIssues[0];

  return {
    test: {
      title: test.title,
      project: test.project,
      scenarioId: test.scenarioId,
      status: test.status,
      error: test.error,
    },
    env: run.env,
    stepsTail,
    regression,
    ...(knownIssue
      ? {
          knownIssue: {
            reason: knownIssue.reason,
            ...(knownIssue.link ? { link: knownIssue.link } : {}),
          },
        }
      : {}),
  };
}

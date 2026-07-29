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
import { findPrevRun, runProjectScopeFilter } from "../analytics/prevRun.js";
import type {
  DiagnoseBrowserDigest,
  DiagnoseContext,
  DiagnoseRegression,
  DiagnoseStepEntry,
} from "./diagnose.js";

/** Сколько последних записей журнала шагов этого теста передавать модели. */
const STEPS_TAIL_LIMIT = 20;

/** Сколько ошибок консоли браузера подмешивать в дайджест диагноза (капа промпта). */
const CONSOLE_ERRORS_LIMIT = 30;

/** Сколько неуспешных сетевых запросов браузера подмешивать в дайджест диагноза. */
const NETWORK_FAILURES_LIMIT = 30;

/**
 * Потолок «сырых» network-событий, из которых на JS-стороне отбираются
 * неуспешные (failed/не-2xx). Проще и переносимее, чем собирать `$or` с
 * диапазонами по `payload.status` (не все тестовые сторы это умеют матчить),
 * а по объёму — тот же порядок, что и хвост журнала шагов (см. STEPS_TAIL_LIMIT).
 */
const NETWORK_RAW_SCAN_LIMIT = 500;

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
 * Тянет капированный дайджест того, что видел браузер за этот прогон (задача
 * #19): ошибки консоли (`level==="error"`) и неуспешные сетевые запросы
 * (`failed` или статус вне 2xx). Оба типа событий — ЧИСТЫЙ лог (см.
 * `runner/events.ts`), сюда попадают события ВСЕГО прогона (не только этого
 * теста) — см. формулировку задачи «this run's console errors».
 *
 * @param store Store.
 * @param seq   Номер прогона.
 * @returns Дайджест (пустые массивы, если репортер не слал browser-события —
 *          например, старые прогоны без наблюдаемости).
 */
async function fetchBrowserObservabilityDigest(
  store: Store,
  seq: number,
): Promise<DiagnoseBrowserDigest> {
  const [consoleDocs, networkDocs] = await Promise.all([
    store.runEvents
      .find({ seq, type: "console", "payload.level": "error" })
      .sort({ _id: 1 })
      .limit(CONSOLE_ERRORS_LIMIT)
      .toArray(),
    store.runEvents
      .find({ seq, type: "network" })
      .sort({ _id: 1 })
      .limit(NETWORK_RAW_SCAN_LIMIT)
      .toArray(),
  ]);

  const consoleErrors = consoleDocs.map((d) => {
    const p = d.payload;
    return {
      text: typeof p.text === "string" ? p.text : "",
      ...(typeof p.location === "string" ? { location: p.location } : {}),
    };
  });

  const networkFailures = networkDocs
    .filter((d) => {
      const p = d.payload;
      const status = typeof p.status === "number" ? p.status : undefined;
      return (
        p.failed === true ||
        (status !== undefined && (status < 200 || status >= 300))
      );
    })
    .slice(0, NETWORK_FAILURES_LIMIT)
    .map((d) => {
      const p = d.payload;
      return {
        method: typeof p.method === "string" ? p.method : "",
        url: typeof p.url === "string" ? p.url : "",
        ...(typeof p.status === "number" ? { status: p.status } : {}),
        ...(typeof p.errorText === "string" ? { errorText: p.errorText } : {}),
      };
    });

  return { consoleErrors, networkFailures };
}

/**
 * Собирает контекст для {@link diagnoseTest} по конкретному упавшему тесту
 * прогона: perTest error/status (из `test`), хвост run_events, диф с прошлым
 * прогоном, активную известную проблему (если есть), дайджест браузерной
 * наблюдаемости прогона (консоль-ошибки + неуспешные запросы, задача #19).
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
  const projectFilter = await runProjectScopeFilter(store, run);
  const [stepsTail, regression, knownIssues, browserDigest] = await Promise.all(
    [
      fetchStepsTail(store, run.seq, test),
      detectRegression(store, run, testId),
      store.knownIssues
        .find({
          testId,
          active: true,
          ...projectFilter,
        })
        .sort({ createdAt: -1 })
        .limit(1)
        .toArray(),
      fetchBrowserObservabilityDigest(store, run.seq),
    ],
  );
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
    browserDigest,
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

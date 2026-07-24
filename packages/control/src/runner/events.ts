import type { Store } from "../store/mongo.js";
import type {
  BrowserConsoleLevel,
  BrowserSsePhase,
  RunEvent,
  RunEventLogDoc,
  RunTestResult,
} from "../store/types.js";

/** Статусы теста, допустимые в событии test-end. */
const TEST_STATUSES: readonly RunTestResult["status"][] = [
  "passed",
  "failed",
  "skipped",
  "flaky",
  "timedOut",
  "interrupted",
];

/** Уровни консольных сообщений браузера, допустимые в событии `console`. */
const CONSOLE_LEVELS: readonly BrowserConsoleLevel[] = [
  "log",
  "info",
  "warn",
  "error",
  "debug",
];

/** Фазы SSE-потока браузера, допустимые в событии `sse`. */
const SSE_PHASES: readonly BrowserSsePhase[] = [
  "open",
  "message",
  "error",
  "close",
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
        ...(typeof b.retry === "number" ? { retry: b.retry } : {}),
        ...(typeof b.scenarioId === "string"
          ? { scenarioId: b.scenarioId }
          : {}),
        ...(typeof b.error === "string" ? { error: b.error } : {}),
      };
    case "step":
      return typeof b.title === "string" && typeof b.testTitle === "string"
        ? { type: "step", title: b.title, testTitle: b.testTitle }
        : null;
    case "step-end":
      if (
        typeof b.testTitle !== "string" ||
        typeof b.project !== "string" ||
        typeof b.title !== "string" ||
        typeof b.category !== "string" ||
        typeof b.durationMs !== "number" ||
        typeof b.depth !== "number"
      ) {
        return null;
      }
      return {
        type: "step-end",
        testTitle: b.testTitle,
        project: b.project,
        title: b.title,
        category: b.category,
        durationMs: b.durationMs,
        depth: b.depth,
        ...(typeof b.error === "string" ? { error: b.error } : {}),
      };
    case "console": {
      // Событие браузерной наблюдаемости (см. SHARED CONTRACT задачи #19):
      // `{ type:"console", ts?, payload:{ level, text, location?, scenarioId? } }`.
      if (b.payload === null || typeof b.payload !== "object") return null;
      const p = b.payload as Record<string, unknown>;
      if (
        typeof p.text !== "string" ||
        !CONSOLE_LEVELS.includes(p.level as BrowserConsoleLevel)
      ) {
        return null;
      }
      return {
        type: "console",
        ...(typeof b.ts === "number" && Number.isFinite(b.ts)
          ? { ts: b.ts }
          : {}),
        payload: {
          level: p.level as BrowserConsoleLevel,
          text: p.text,
          ...(typeof p.location === "string" ? { location: p.location } : {}),
          ...(typeof p.scenarioId === "string"
            ? { scenarioId: p.scenarioId }
            : {}),
        },
      };
    }
    case "network": {
      // `{ type:"network", ts?, payload:{ method, url, status?, resourceType?,
      //    durationMs?, failed?, errorText?, scenarioId? } }`.
      if (b.payload === null || typeof b.payload !== "object") return null;
      const p = b.payload as Record<string, unknown>;
      if (typeof p.method !== "string" || typeof p.url !== "string") {
        return null;
      }
      // Карта заголовков (F12-детали, #41): принимаем только строковые
      // значения; сама МАСКИРОВКА секретных заголовков (authorization/cookie/
      // set-cookie/x-internal-secret и т.п.) — на стороне e2e ДО отправки.
      const stringMap = (v: unknown): Record<string, string> | undefined => {
        if (v === null || typeof v !== "object" || Array.isArray(v)) {
          return undefined;
        }
        const out: Record<string, string> = {};
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
          if (typeof val === "string") out[k] = val;
        }
        return Object.keys(out).length > 0 ? out : undefined;
      };
      const reqHeaders = stringMap(p.reqHeaders);
      const respHeaders = stringMap(p.respHeaders);
      return {
        type: "network",
        ...(typeof b.ts === "number" && Number.isFinite(b.ts)
          ? { ts: b.ts }
          : {}),
        payload: {
          method: p.method,
          url: p.url,
          ...(typeof p.status === "number" ? { status: p.status } : {}),
          ...(typeof p.resourceType === "string"
            ? { resourceType: p.resourceType }
            : {}),
          ...(typeof p.durationMs === "number"
            ? { durationMs: p.durationMs }
            : {}),
          ...(typeof p.failed === "boolean" ? { failed: p.failed } : {}),
          ...(typeof p.errorText === "string"
            ? { errorText: p.errorText }
            : {}),
          ...(typeof p.scenarioId === "string"
            ? { scenarioId: p.scenarioId }
            : {}),
          // F12-детали (#41) — passthrough (заголовки/превью тел, маскировка в e2e).
          ...(reqHeaders ? { reqHeaders } : {}),
          ...(respHeaders ? { respHeaders } : {}),
          ...(typeof p.reqBodyPreview === "string"
            ? { reqBodyPreview: p.reqBodyPreview }
            : {}),
          ...(typeof p.respBodyPreview === "string"
            ? { respBodyPreview: p.respBodyPreview }
            : {}),
        },
      };
    }
    case "sse": {
      // `{ type:"sse", ts?, payload:{ url, phase, eventName?, dataPreview?,
      //    bytes?, scenarioId? } }`.
      if (b.payload === null || typeof b.payload !== "object") return null;
      const p = b.payload as Record<string, unknown>;
      if (
        typeof p.url !== "string" ||
        !SSE_PHASES.includes(p.phase as BrowserSsePhase)
      ) {
        return null;
      }
      return {
        type: "sse",
        ...(typeof b.ts === "number" && Number.isFinite(b.ts)
          ? { ts: b.ts }
          : {}),
        payload: {
          url: p.url,
          phase: p.phase as BrowserSsePhase,
          ...(typeof p.eventName === "string"
            ? { eventName: p.eventName }
            : {}),
          ...(typeof p.dataPreview === "string"
            ? { dataPreview: p.dataPreview }
            : {}),
          ...(typeof p.bytes === "number" ? { bytes: p.bytes } : {}),
          ...(typeof p.scenarioId === "string"
            ? { scenarioId: p.scenarioId }
            : {}),
        },
      };
    }
    default:
      return null;
  }
}

/**
 * Валидирует тело запроса, которое может быть ОДНИМ событием (обратная
 * совместимость) или МАССИВОМ событий (батч `step-end` от репортера).
 *
 * @param body Произвольный JSON из тела запроса.
 * @returns Массив разобранных событий (может быть пустым для `[]`) или null,
 *          если тело — не объект/массив, либо хотя бы один элемент невалиден.
 */
export function parseRunEvents(body: unknown): RunEvent[] | null {
  if (Array.isArray(body)) {
    const events: RunEvent[] = [];
    for (const item of body) {
      const parsed = parseRunEvent(item);
      if (!parsed) return null;
      events.push(parsed);
    }
    return events;
  }
  const single = parseRunEvent(body);
  return single ? [single] : null;
}

/**
 * Применяет к RunDoc «прогрессную» часть события (без учёта журнала шагов):
 * `run-begin` → `$inc progress.total` (стадии складываются); `test-begin` →
 * `$set progress.current`; `test-end` → `$inc progress.done` + `$push perTest`
 * (с `$slice: -500`, чтобы не разрастаться при ретраях); `step` → текущий шаг;
 * `step-end` прогресс не трогает (только журнал, см. {@link toLogEntry}).
 *
 * Фильтр `{ seq, status: "running" }` в каждом updateOne — та же гарантия, что
 * раньше давал предварительный `findOne` в `applyRunEvent`: обновление
 * применяется, только пока прогон ещё выполняется.
 */
async function applyProgress(
  store: Store,
  seq: number,
  event: RunEvent,
): Promise<void> {
  switch (event.type) {
    case "run-begin":
      await store.runs.updateOne(
        { seq, status: "running" },
        { $inc: { "progress.total": event.total } },
      );
      return;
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
            // Новый тест начался — сбрасываем текущий шаг (наполнят события `step`).
            "progress.currentStep": "",
          },
        },
      );
      return;
    case "test-end": {
      const result: RunTestResult = {
        title: event.title,
        project: event.project,
        status: event.status,
        durationMs: event.durationMs,
        ...(event.scenarioId ? { scenarioId: event.scenarioId } : {}),
        ...(event.error ? { error: event.error } : {}),
      };
      // Ретраи (retry>0) НЕ увеличивают done: total считает каждый тест один раз
      // (suite.allTests().length), а test-end прилетает на КАЖДУЮ попытку — без
      // этой развилки done превышал бы total (баг «94/90»). perTest копим по всем
      // попыткам (живой лог показывает ретрай); финальный perTest перезапишется
      // парсом JSON-репорта в runner при завершении прогона.
      const isRetry = (event.retry ?? 0) > 0;
      await store.runs.updateOne(
        { seq, status: "running" },
        {
          ...(isRetry ? {} : { $inc: { "progress.done": 1 } }),
          $push: { perTest: { $each: [result], $slice: -500 } },
        },
      );
      return;
    }
    case "step":
      // Живой лог «куда кликает»: обновляем текущий шаг активного теста.
      await store.runs.updateOne(
        { seq, status: "running" },
        { $set: { "progress.currentStep": event.title } },
      );
      return;
    case "step-end":
      // Полная хронология шага уходит в run_events (toLogEntry); указатель
      // progress.currentStep для неё не меняем — за это отвечает "step".
      return;
    case "console":
    case "network":
    case "sse":
      // Браузерная наблюдаемость — ЧИСТЫЙ лог (см. toLogEntry): run/perTest
      // не трогаем, только запись в run_events.
      return;
  }
}

/**
 * Превращает событие в запись полного журнала (qa_db.run_events), если это
 * событие вообще стоит хронологии (`test-begin`/`test-end`/`step-end`, а
 * также `console`/`network`/`sse` — браузерная наблюдаемость). `run-begin`/
 * `step` в журнал не попадают: `run-begin` — не про конкретный шаг, `step` —
 * эфемерный указатель "куда кликает" (см. progress.currentStep).
 *
 * Для `console`/`network`/`sse` используем `ts` из события (момент фиксации
 * на стороне браузера), если он передан — иначе, как и для прочих типов,
 * момент применения события на control.
 *
 * @param seq   Номер прогона.
 * @param event Валидированное событие.
 * @returns Запись для `run_events` или null, если для этого типа события
 *          журнал не ведётся.
 */
function toLogEntry(seq: number, event: RunEvent): RunEventLogDoc | null {
  const ts = new Date();
  switch (event.type) {
    case "test-begin":
      return {
        seq,
        ts,
        type: "test-begin",
        payload: {
          title: event.title,
          project: event.project,
          ...(event.scenarioId ? { scenarioId: event.scenarioId } : {}),
        },
      };
    case "test-end":
      return {
        seq,
        ts,
        type: "test-end",
        payload: {
          title: event.title,
          project: event.project,
          status: event.status,
          durationMs: event.durationMs,
          ...(event.scenarioId ? { scenarioId: event.scenarioId } : {}),
          ...(event.error ? { error: event.error } : {}),
        },
      };
    case "step-end":
      return {
        seq,
        ts,
        type: "step-end",
        payload: {
          testTitle: event.testTitle,
          project: event.project,
          title: event.title,
          category: event.category,
          durationMs: event.durationMs,
          depth: event.depth,
          ...(event.error ? { error: event.error } : {}),
        },
      };
    case "console":
      return {
        seq,
        ts: event.ts !== undefined ? new Date(event.ts) : ts,
        type: "console",
        payload: { ...event.payload },
      };
    case "network":
      return {
        seq,
        ts: event.ts !== undefined ? new Date(event.ts) : ts,
        type: "network",
        payload: { ...event.payload },
      };
    case "sse":
      return {
        seq,
        ts: event.ts !== undefined ? new Date(event.ts) : ts,
        type: "sse",
        payload: { ...event.payload },
      };
    default:
      return null;
  }
}

/**
 * Атомарно применяет ОДНО событие прогресса к RunDoc (см. {@link applyProgress})
 * и, если событие входит в полный журнал шагов, пишет запись в `run_events`.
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

  await applyProgress(store, seq, event);
  const logEntry = toLogEntry(seq, event);
  if (logEntry) await store.runEvents.insertOne(logEntry);
  return "ok";
}

/**
 * Атомарно применяет ПАЧКУ событий (батч `step-end` от репортера, либо любой
 * другой массив событий) к одному и тому же прогону: один `findOne`, все
 * прогрессные обновления по очереди, затем один `insertMany` в `run_events`
 * (вместо N отдельных вставок).
 *
 * @param store  Стор Mongo.
 * @param seq    Номер прогона (QA_RUN_SEQ).
 * @param events Валидированные события (см. {@link parseRunEvents}).
 * @returns `ok` — применено (в т.ч. для пустого массива); `not-found` — прогона
 *          нет (404); `conflict` — прогон не запущен/уже завершён (409).
 */
export async function applyRunEvents(
  store: Store,
  seq: number,
  events: RunEvent[],
): Promise<ApplyEventResult> {
  if (events.length === 0) return "ok";
  const run = await store.runs.findOne({ seq });
  if (!run) return "not-found";
  if (run.status !== "running") return "conflict";

  const logDocs: RunEventLogDoc[] = [];
  for (const event of events) {
    await applyProgress(store, seq, event);
    const logEntry = toLogEntry(seq, event);
    if (logEntry) logDocs.push(logEntry);
  }
  if (logDocs.length > 0) await store.runEvents.insertMany(logDocs);
  return "ok";
}

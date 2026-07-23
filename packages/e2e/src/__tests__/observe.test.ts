/**
 * Юнит-тесты захвата консоли/сети/SSE (`../fixtures/observe`).
 *
 * Запуск: `npm run test:unit --workspace @qa/e2e`.
 * Реального браузера/сети нет: `Page`/`Request`/`Response`/`ConsoleMessage` —
 * минимальные фейки (тот же приём, что `fakeClient()` в `screencast.test.ts`),
 * `fetch` — замоканный. Проверяются: маппинг/сэмплинг/лимиты (чистые функции)
 * и их совместная работа в `createObserverSink`/`attachObserver`.
 */

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import type {
  ConsoleMessage,
  Page,
  Request,
  Response as PwResponse,
  TestInfo,
} from "@playwright/test";
import {
  attachObserver,
  buildTruncationNotice,
  CHANNEL_CAPS,
  createCapState,
  createObserverSink,
  isSseContentType,
  mapConsoleLevel,
  resolveObserveEnv,
  shouldCaptureNetwork,
  takeCapSlot,
  truncateText,
  type ObserveEnv,
} from "../fixtures/observe";

const ENV: ObserveEnv = {
  active: true,
  controlUrl: "http://127.0.0.1:9999",
  internalSecret: "s3cr3t",
  runSeq: "42",
};

/** Подменяет глобальный `fetch`, собирая тела запросов как разобранный JSON. */
function mockFetch(
  t: { mock: { method: typeof mock.method } },
  responder?: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: Array<{ url: string; init: RequestInit; body: unknown[] }> = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as unknown[];
      calls.push({ url, init, body });
      return responder
        ? await responder(url, init)
        : new Response(null, { status: 204 });
    },
  );
  return calls;
}

/**
 * Прокручивает несколько микротасков подряд — нужна после `t.mock.timers.tick()`,
 * чтобы дать домотать цепочку `await fetch(...) → await responder(...)` внутри
 * `flush()` (замоканный `fetch` — тоже `async`, поэтому это не 1 микротаск, а
 * несколько связанных `.then`); дешевле и надёжнее реального `setImmediate`.
 */
async function flushMicrotasks(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/** Фейковая страница: минимальный EventEmitter (`on`/`off`/`emit`). */
function fakePage() {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const onCalls: string[] = [];
  const offCalls: string[] = [];
  const page = {
    on: (event: string, cb: (payload: unknown) => void) => {
      onCalls.push(event);
      const arr = listeners.get(event) ?? [];
      arr.push(cb);
      listeners.set(event, arr);
      return page;
    },
    off: (event: string, cb: (payload: unknown) => void) => {
      offCalls.push(event);
      const arr = listeners.get(event) ?? [];
      listeners.set(
        event,
        arr.filter((l) => l !== cb),
      );
      return page;
    },
  };
  return {
    page: page as unknown as Page,
    onCalls,
    offCalls,
    emit(event: string, payload: unknown): void {
      for (const l of listeners.get(event) ?? []) l(payload);
    },
    listenerCount(event: string): number {
      return (listeners.get(event) ?? []).length;
    },
  };
}

/** Фейковое тест-инфо: только `annotations` (единственное, что читает observe.ts). */
function fakeTestInfo(
  annotations: Array<{ type: string; description?: string }> = [],
): Pick<TestInfo, "annotations"> {
  return { annotations };
}

interface FakeRequestOptions {
  method?: string;
  url?: string;
  resourceType?: string;
  failureErrorText?: string | null;
  responseStart?: number;
  sizes?: () => Promise<{ responseBodySize: number }>;
}

function fakeRequest(opts: FakeRequestOptions = {}): Request {
  const req = {
    method: () => opts.method ?? "GET",
    url: () => opts.url ?? "https://example.test/api",
    resourceType: () => opts.resourceType ?? "fetch",
    failure: () =>
      opts.failureErrorText !== undefined && opts.failureErrorText !== null
        ? { errorText: opts.failureErrorText }
        : null,
    timing: () => ({
      startTime: 0,
      domainLookupStart: -1,
      domainLookupEnd: -1,
      connectStart: -1,
      secureConnectionStart: -1,
      connectEnd: -1,
      requestStart: -1,
      responseStart: opts.responseStart ?? -1,
      responseEnd: -1,
    }),
    sizes:
      opts.sizes ?? (async () => ({ responseBodySize: 123 })),
  };
  return req as unknown as Request;
}

function fakeResponse(
  request: Request,
  opts: { status?: number; contentType?: string; url?: string } = {},
): PwResponse {
  const res = {
    request: () => request,
    status: () => opts.status ?? 200,
    url: () => opts.url ?? (request as unknown as { url(): string }).url(),
    headers: () =>
      opts.contentType !== undefined
        ? { "content-type": opts.contentType }
        : {},
  };
  return res as unknown as PwResponse;
}

function fakeConsoleMessage(
  type: string,
  text: string,
  location: { url: string; lineNumber: number; columnNumber: number } = {
    url: "",
    lineNumber: 0,
    columnNumber: 0,
  },
): ConsoleMessage {
  return {
    type: () => type,
    text: () => text,
    location: () => location,
  } as unknown as ConsoleMessage;
}

// ── resolveObserveEnv ────────────────────────────────────────────────────────

test("resolveObserveEnv: заданы controlUrl и runSeq — active=true, значения триммятся", () => {
  const env = resolveObserveEnv({
    QA_CONTROL_URL: "  http://127.0.0.1:8091 ",
    QA_INTERNAL_SECRET: " secret ",
    QA_RUN_SEQ: " 7 ",
  });
  assert.deepEqual(env, {
    active: true,
    controlUrl: "http://127.0.0.1:8091",
    internalSecret: "secret",
    runSeq: "7",
  });
});

test("resolveObserveEnv: без controlUrl или без runSeq — active=false", () => {
  assert.equal(resolveObserveEnv({}).active, false);
  assert.equal(
    resolveObserveEnv({ QA_CONTROL_URL: "http://x" }).active,
    false,
  );
  assert.equal(resolveObserveEnv({ QA_RUN_SEQ: "1" }).active, false);
});

// ── mapConsoleLevel ──────────────────────────────────────────────────────────

test("mapConsoleLevel: прямые соответствия + служебные типы как log", () => {
  assert.equal(mapConsoleLevel("error"), "error");
  assert.equal(mapConsoleLevel("warning"), "warn");
  assert.equal(mapConsoleLevel("info"), "info");
  assert.equal(mapConsoleLevel("debug"), "debug");
  assert.equal(mapConsoleLevel("log"), "log");
  assert.equal(mapConsoleLevel("dir"), "log");
  assert.equal(mapConsoleLevel("trace"), "log");
  assert.equal(mapConsoleLevel("startGroupCollapsed"), "log");
  assert.equal(mapConsoleLevel(""), "log");
});

// ── isSseContentType ─────────────────────────────────────────────────────────

test("isSseContentType: распознаёт text/event-stream (с параметрами, регистронезависимо)", () => {
  assert.equal(isSseContentType("text/event-stream"), true);
  assert.equal(isSseContentType("text/event-stream; charset=utf-8"), true);
  assert.equal(isSseContentType("TEXT/EVENT-STREAM"), true);
  assert.equal(isSseContentType("  text/event-stream  ;x=1"), true);
});

test("isSseContentType: прочие content-type / отсутствие — false", () => {
  assert.equal(isSseContentType("application/json"), false);
  assert.equal(isSseContentType(""), false);
  assert.equal(isSseContentType(undefined), false);
  assert.equal(isSseContentType("text/plain"), false);
});

// ── shouldCaptureNetwork ─────────────────────────────────────────────────────

test("shouldCaptureNetwork: xhr/fetch/document/eventsource/websocket — всегда true", () => {
  for (const resourceType of [
    "xhr",
    "fetch",
    "document",
    "eventsource",
    "websocket",
  ]) {
    assert.equal(
      shouldCaptureNetwork({ resourceType, status: 200, failed: false }),
      true,
      resourceType,
    );
  }
});

test("shouldCaptureNetwork: отказ (failed) — всегда true, независимо от типа", () => {
  assert.equal(
    shouldCaptureNetwork({ resourceType: "image", failed: true }),
    true,
  );
});

test("shouldCaptureNetwork: не-2xx статус — true даже для статики", () => {
  assert.equal(
    shouldCaptureNetwork({ resourceType: "image", status: 404, failed: false }),
    true,
  );
  assert.equal(
    shouldCaptureNetwork({ resourceType: "font", status: 304, failed: false }),
    true,
  );
});

test("shouldCaptureNetwork: статика с обычным 2xx — false (дропаем)", () => {
  for (const resourceType of [
    "image",
    "font",
    "stylesheet",
    "media",
    "script",
    "manifest",
    "other",
  ]) {
    assert.equal(
      shouldCaptureNetwork({ resourceType, status: 200, failed: false }),
      false,
      resourceType,
    );
  }
});

// ── takeCapSlot / createCapState ─────────────────────────────────────────────

test("takeCapSlot: 'emit' пока не достигнут лимит, затем одноразовый 'emit-and-notice', дальше 'drop'", () => {
  const state = createCapState();
  const limit = 3;
  assert.equal(takeCapSlot(state, limit), "emit");
  assert.equal(takeCapSlot(state, limit), "emit");
  assert.equal(takeCapSlot(state, limit), "emit");
  assert.equal(state.count, limit);
  assert.equal(takeCapSlot(state, limit), "emit-and-notice");
  assert.equal(takeCapSlot(state, limit), "drop");
  assert.equal(takeCapSlot(state, limit), "drop");
});

test("buildTruncationNotice: событие типа console с точным текстом ТЗ", () => {
  const event = buildTruncationNotice("network", 800, 12345);
  assert.equal(event.type, "console");
  assert.equal(event.ts, 12345);
  assert.equal(event.payload.level, "warn");
  assert.equal(
    event.payload.text,
    "(обрезано: превышен лимит 800 событий канала network)",
  );
});

// ── truncateText ─────────────────────────────────────────────────────────────

test("truncateText: короткий текст не трогает, длинный обрезает с маркером", () => {
  assert.equal(truncateText("короткий"), "короткий");
  const long = "x".repeat(2500);
  const truncated = truncateText(long);
  assert.equal(truncated.length, 2001);
  assert.ok(truncated.endsWith("…"));
});

// ── createObserverSink: батчинг/лимиты/409 ──────────────────────────────────

test("createObserverSink: env.active=false — no-op синк, fetch не вызывается", async (t) => {
  const calls = mockFetch(t);
  const sink = createObserverSink({ ...ENV, active: false });
  sink.pushConsole({ level: "log", text: "x" });
  sink.pushNetwork({ method: "GET", url: "https://x" });
  sink.pushSse({ url: "https://x", phase: "open" });
  await sink.stop();
  assert.equal(calls.length, 0);
});

test("createObserverSink: батчит и шлёт на тот же /events эндпоинт с секретом", async (t) => {
  const calls = mockFetch(t);
  const sink = createObserverSink(ENV);
  sink.pushConsole({ level: "error", text: "boom" });
  sink.pushNetwork({ method: "GET", url: "https://example.test" });
  await sink.stop();

  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(
    call.url,
    "http://127.0.0.1:9999/api/v1/qa/internal/runs/42/events",
  );
  assert.equal(call.init.method, "POST");
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers["x-internal-secret"], "s3cr3t");
  assert.equal(headers["content-type"], "application/json");
  assert.equal(call.body.length, 2);
  assert.deepEqual(call.body[0], {
    type: "console",
    ts: (call.body[0] as { ts: number }).ts,
    payload: { level: "error", text: "boom" },
  });
});

test("createObserverSink: флаш идёт по таймеру (~1с) без ожидания stop()", async (t) => {
  const calls = mockFetch(t);
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const sink = createObserverSink(ENV);
  sink.pushConsole({ level: "log", text: "тик" });
  assert.equal(calls.length, 0, "до тика таймера ничего не отправлено");
  t.mock.timers.tick(1000);
  await flushMicrotasks();
  assert.equal(calls.length, 1, "после ~1с должен уйти батч");
  await sink.stop();
});

test("createObserverSink: лимит канала — ровно N событий + одна заметка, дальше 'drop' молча", async (t) => {
  const calls = mockFetch(t);
  const limit = CHANNEL_CAPS.sse;
  const sink = createObserverSink(ENV);
  for (let i = 0; i < limit + 5; i++) {
    sink.pushSse({ url: `https://x/${i}`, phase: "open" });
  }
  await sink.stop();

  assert.equal(calls.length, 1);
  const body = calls[0]!.body as Array<{
    type: string;
    payload: { text?: string };
  }>;
  assert.equal(body.length, limit + 1, "N событий + 1 итоговая заметка");
  const sseCount = body.filter((e) => e.type === "sse").length;
  assert.equal(sseCount, limit);
  const notice = body[body.length - 1]!;
  assert.equal(notice.type, "console");
  assert.equal(
    notice.payload.text,
    `(обрезано: превышен лимит ${limit} событий канала sse)`,
  );
});

test("createObserverSink: 409 (прогон уже не running) — дальше не копим и не шлём", async (t) => {
  const calls = mockFetch(t, () => new Response(null, { status: 409 }));
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });

  const sink = createObserverSink(ENV);
  sink.pushConsole({ level: "log", text: "первый" });
  t.mock.timers.tick(1000);
  await flushMicrotasks();
  assert.equal(calls.length, 1, "первый флаш ушёл и получил 409");

  // После 409 новые push — no-op (pushChecked гасит их сразу, dropRemaining=true).
  sink.pushConsole({ level: "log", text: "второй" });
  sink.pushConsole({ level: "log", text: "третий" });
  t.mock.timers.tick(1000);
  await flushMicrotasks();
  assert.equal(calls.length, 1, "после 409 повторных POST быть не должно");

  await sink.stop();
  assert.equal(calls.length, 1, "и финальный flush в stop() тоже не шлёт");
});

test("createObserverSink: сеть недоступна при POST — не бросает (ошибка глотается)", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNREFUSED");
  });
  const sink = createObserverSink(ENV);
  sink.pushConsole({ level: "log", text: "x" });
  await assert.doesNotReject(sink.stop());
});

// ── attachObserver: подключение к странице ──────────────────────────────────

test("attachObserver: env.active=false — ни один листенер не вешается, stop() безопасен", async () => {
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), {
    ...ENV,
    active: false,
  });
  assert.equal(fake.onCalls.length, 0);
  await assert.doesNotReject(handle.stop());
});

test("attachObserver: console — все уровни маппятся и уходят батчем", async (t) => {
  const calls = mockFetch(t);
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), ENV);

  fake.emit("console", fakeConsoleMessage("error", "боль"));
  fake.emit("console", fakeConsoleMessage("warning", "внимание"));
  fake.emit("console", fakeConsoleMessage("log", "инфо"));
  await handle.stop();

  assert.equal(calls.length, 1);
  const body = calls[0]!.body as Array<{
    type: string;
    payload: { level: string; text: string };
  }>;
  assert.deepEqual(
    body.map((e) => e.payload.level),
    ["error", "warn", "log"],
  );
});

test("attachObserver: сеть — xhr/fetch попадает в канал, статика с 2xx — нет; durationMs из timing()", async (t) => {
  const calls = mockFetch(t);
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), ENV);

  const apiRequest = fakeRequest({
    method: "POST",
    url: "https://example.test/api/ask",
    resourceType: "fetch",
    responseStart: 42,
  });
  fake.emit("request", apiRequest);
  fake.emit("response", fakeResponse(apiRequest, { status: 200 }));

  const imgRequest = fakeRequest({
    url: "https://example.test/logo.png",
    resourceType: "image",
  });
  fake.emit("request", imgRequest);
  fake.emit("response", fakeResponse(imgRequest, { status: 200 }));

  await handle.stop();

  assert.equal(calls.length, 1);
  const body = calls[0]!.body as Array<{
    type: string;
    payload: { url: string; durationMs?: number; resourceType?: string };
  }>;
  const network = body.filter((e) => e.type === "network");
  assert.equal(network.length, 1, "картинка с 2xx не должна попасть в канал");
  assert.equal(network[0]!.payload.url, "https://example.test/api/ask");
  assert.equal(network[0]!.payload.durationMs, 42);
  assert.equal(network[0]!.payload.resourceType, "fetch");
});

test("attachObserver: SSE — content-type триггерит open, requestfinished — close с bytes", async (t) => {
  const calls = mockFetch(t);
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), ENV);

  const req = fakeRequest({
    method: "POST",
    url: "https://example.test/llm/user/chat/ask",
    resourceType: "fetch",
    sizes: async () => ({ responseBodySize: 4096 }),
  });
  fake.emit("request", req);
  fake.emit(
    "response",
    fakeResponse(req, {
      status: 200,
      contentType: "text/event-stream; charset=utf-8",
    }),
  );
  fake.emit("requestfinished", req);
  await handle.stop();

  assert.equal(calls.length, 1);
  const body = calls[0]!.body as Array<{
    type: string;
    payload: { phase?: string; bytes?: number };
  }>;
  const sse = body.filter((e) => e.type === "sse");
  assert.equal(sse.length, 2);
  assert.equal(sse[0]!.payload.phase, "open");
  assert.equal(sse[1]!.payload.phase, "close");
  assert.equal(sse[1]!.payload.bytes, 4096);
  // SSE-запрос — resourceType fetch, поэтому он ЕЩЁ И в канале network (always-capture).
  assert.equal(body.filter((e) => e.type === "network").length, 1);
});

test("attachObserver: requestfailed — network(failed) + errorText, и sse-error если поток уже был open", async (t) => {
  const calls = mockFetch(t);
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), ENV);

  // Обычный (не SSE) отказ БЕЗ предшествующего response: request → requestfailed.
  const plainReq = fakeRequest({
    method: "GET",
    url: "https://example.test/plain",
    resourceType: "fetch",
    failureErrorText: "net::ERR_CONNECTION_REFUSED",
  });
  fake.emit("request", plainReq);
  fake.emit("requestfailed", plainReq);

  // Прерванный посреди стрима SSE: response (open) УЖЕ пришёл, потом обрыв —
  // это два разных браузерных события, поэтому это ДВЕ отдельные сетевые
  // записи (см. комментарий в observe.ts у `onRequestFailed`), а не одна.
  const sseReq = fakeRequest({
    method: "GET",
    url: "https://example.test/stream",
    resourceType: "fetch",
    failureErrorText: "net::ERR_FAILED",
  });
  fake.emit("request", sseReq);
  fake.emit(
    "response",
    fakeResponse(sseReq, { status: 200, contentType: "text/event-stream" }),
  );
  fake.emit("requestfailed", sseReq);
  await handle.stop();

  const body = calls[0]!.body as Array<{
    type: string;
    payload: {
      url: string;
      status?: number;
      failed?: boolean;
      errorText?: string;
      phase?: string;
    };
  }>;
  const network = body.filter((e) => e.type === "network");
  // plainReq → 1 запись (failed); sseReq → 2 записи (open-time 200 + failed).
  assert.equal(network.length, 3);
  const plainEntry = network.find((e) => e.payload.url.endsWith("/plain"));
  assert.equal(plainEntry?.payload.failed, true);
  assert.equal(plainEntry?.payload.errorText, "net::ERR_CONNECTION_REFUSED");
  const streamEntries = network.filter((e) => e.payload.url.endsWith("/stream"));
  assert.equal(streamEntries.length, 2);
  assert.equal(streamEntries[0]!.payload.status, 200);
  assert.equal(streamEntries[0]!.payload.failed, undefined);
  assert.equal(streamEntries[1]!.payload.failed, true);
  assert.equal(streamEntries[1]!.payload.errorText, "net::ERR_FAILED");

  const sse = body.filter((e) => e.type === "sse");
  assert.equal(sse.some((e) => e.payload.phase === "error"), true);
});

test("attachObserver: scenarioId из testInfo.annotations попадает в payload", async (t) => {
  const calls = mockFetch(t);
  const fake = fakePage();
  const testInfo = fakeTestInfo([
    { type: "scenario-id", description: "scn-42" },
  ]);
  const handle = attachObserver(fake.page, testInfo, ENV);

  fake.emit("console", fakeConsoleMessage("log", "с id"));
  await handle.stop();

  const body = calls[0]!.body as Array<{
    payload: { scenarioId?: string };
  }>;
  assert.equal(body[0]!.payload.scenarioId, "scn-42");
});

test("attachObserver: stop() снимает все листенеры (off на каждое событие, что было on)", async (t) => {
  mockFetch(t);
  const fake = fakePage();
  const handle = attachObserver(fake.page, fakeTestInfo(), ENV);
  const registered = [...fake.onCalls].sort();
  await handle.stop();
  assert.deepEqual([...fake.offCalls].sort(), registered);
  for (const event of registered) {
    assert.equal(fake.listenerCount(event), 0, event);
  }
});

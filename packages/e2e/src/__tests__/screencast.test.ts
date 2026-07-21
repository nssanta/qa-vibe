/**
 * Юнит-тесты live CDP screencast (`../fixtures/screencast`).
 *
 * Запуск: `npm run test:unit --workspace @qa/e2e`.
 * CDP-клиент и `fetch` — фейковые/замоканные: настоящий браузер тут не нужен
 * (та часть, что реально дёргает `page.context().newCDPSession`, проверена
 * вручную одноразовым живым прогоном — см. отчёт задачи).
 */

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import {
  attachScreencast,
  attachScreencastToClient,
  resolveScreencastEnv,
  withScreencast,
  type ScreencastClient,
  type ScreencastEnv,
} from "../fixtures/screencast";

const ENV: ScreencastEnv = {
  live: true,
  controlUrl: "http://127.0.0.1:9999",
  internalSecret: "s3cr3t",
  runSeq: "42",
};

/** Фейковый CDP-клиент: пишет все `send()` в лог, эмитит события через `emit()`. */
function fakeClient() {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const sent: Array<{ method: string; params?: unknown }> = [];
  let detachCalls = 0;

  const client: ScreencastClient = {
    send: (async (method: string, params?: unknown) => {
      sent.push({ method, params });
      return {};
    }) as ScreencastClient["send"],
    on: ((event: string, listener: (payload: unknown) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(listener);
      listeners.set(event, arr);
      return client;
    }) as ScreencastClient["on"],
    off: ((event: string, listener: (payload: unknown) => void) => {
      const arr = listeners.get(event) ?? [];
      listeners.set(
        event,
        arr.filter((l) => l !== listener),
      );
      return client;
    }) as ScreencastClient["off"],
    detach: async () => {
      detachCalls += 1;
    },
  };

  return {
    client,
    sent,
    emit(event: string, payload: unknown): void {
      for (const l of listeners.get(event) ?? []) l(payload);
    },
    listenerCount(event: string): number {
      return (listeners.get(event) ?? []).length;
    },
    get detachCalls(): number {
      return detachCalls;
    },
  };
}

/** Подменяет глобальный `fetch` на месте вызова, автоматически восстанавливается после теста. */
function mockFetch(t: { mock: { method: typeof mock.method } }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status: 204 });
  });
  return calls;
}

// ── resolveScreencastEnv ──────────────────────────────────────────────────

test("resolveScreencastEnv: QA_LIVE=1 включает live, остальные поля триммятся", () => {
  const env = resolveScreencastEnv({
    QA_LIVE: "1",
    QA_CONTROL_URL: "  http://127.0.0.1:8091 ",
    QA_INTERNAL_SECRET: " secret ",
    QA_RUN_SEQ: " 7 ",
  });
  assert.deepEqual(env, {
    live: true,
    controlUrl: "http://127.0.0.1:8091",
    internalSecret: "secret",
    runSeq: "7",
  });
});

test("resolveScreencastEnv: без QA_LIVE=1 (в т.ч. пусто/другое значение) — live=false", () => {
  assert.equal(resolveScreencastEnv({}).live, false);
  assert.equal(resolveScreencastEnv({ QA_LIVE: "0" }).live, false);
  assert.equal(resolveScreencastEnv({ QA_LIVE: "true" }).live, false);
});

// ── attachScreencast: гейты QA_LIVE / browserName (не трогают Page вообще) ──

test("attachScreencast: QA_LIVE≠1 — не создаёт CDP-сессию и ничего не шлёт", async () => {
  const page = {
    context: () => {
      throw new Error("newCDPSession не должен был вызываться при QA_LIVE≠1");
    },
  } as unknown as Page;

  const stop = await attachScreencast(page, "chromium", {
    ...ENV,
    live: false,
  });
  await assert.doesNotReject(stop());
});

test("attachScreencast: не-Chromium — не создаёт CDP-сессию даже при QA_LIVE=1", async () => {
  const page = {
    context: () => {
      throw new Error("newCDPSession не должен был вызываться для не-Chromium");
    },
  } as unknown as Page;

  const stop = await attachScreencast(page, "firefox", ENV);
  await assert.doesNotReject(stop());
});

test("attachScreencast: Chromium + QA_LIVE=1 — создаёт CDP-сессию и стартует screencast", async () => {
  const fake = fakeClient();
  const page = {
    context: () => ({
      newCDPSession: async () => fake.client,
    }),
  } as unknown as Page;

  const stop = await attachScreencast(page, "chromium", ENV);
  assert.ok(
    fake.sent.some((s) => s.method === "Page.startScreencast"),
    "должен вызвать Page.startScreencast",
  );
  const startCall = fake.sent.find((s) => s.method === "Page.startScreencast");
  assert.deepEqual(startCall?.params, {
    format: "jpeg",
    quality: 50,
    maxWidth: 1280,
    maxHeight: 800,
    everyNthFrame: 2,
  });
  await stop();
});

// ── attachScreencastToClient: ack/POST/троттлинг/остановка ──────────────────

test("attachScreencastToClient: на каждый кадр шлётся ack, и только он — без троттлинга", async (t) => {
  const calls = mockFetch(t);
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  fake.emit("Page.screencastFrame", { data: "AAA", sessionId: 1 });
  fake.emit("Page.screencastFrame", { data: "BBB", sessionId: 2 });
  fake.emit("Page.screencastFrame", { data: "CCC", sessionId: 3 });
  // ack — синхронный по эмиту (await client.send внутри не блокирует эмит),
  // даём микротаскам отработать перед проверкой.
  await Promise.resolve();

  const acks = fake.sent.filter((s) => s.method === "Page.screencastFrameAck");
  assert.deepEqual(
    acks.map((a) => a.params),
    [{ sessionId: 1 }, { sessionId: 2 }, { sessionId: 3 }],
    "ack должен уйти на каждый кадр, с его sessionId, в порядке эмита",
  );
  await stop();
});

test("attachScreencastToClient: POST уходит на верный URL с секретом и телом кадра", async (t) => {
  const calls = mockFetch(t);
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  fake.emit("Page.screencastFrame", { data: "ZmFrZQ==", sessionId: 1 });
  await Promise.resolve();

  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call, "должен быть ровно один POST-вызов");
  const { url, init } = call;
  assert.equal(url, "http://127.0.0.1:9999/api/v1/qa/internal/runs/42/frame");
  assert.equal(init.method, "POST");
  const headers = init.headers as Record<string, string>;
  assert.equal(headers["x-internal-secret"], "s3cr3t");
  assert.equal(headers["content-type"], "application/json");
  const body = JSON.parse(init.body as string) as {
    frameNo: number;
    ts: number;
    dataBase64: string;
  };
  assert.equal(body.frameNo, 1);
  assert.equal(body.dataBase64, "ZmFrZQ==");
  assert.equal(typeof body.ts, "number");
  await stop();
});

test("attachScreencastToClient: POST уходит с AbortSignal-таймаутом — подвисший control-plane не держит сокет вечно", async (t) => {
  const calls = mockFetch(t);
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  fake.emit("Page.screencastFrame", { data: "AAA", sessionId: 1 });
  await Promise.resolve();

  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call, "должен быть ровно один POST-вызов");
  const signal = call.init.signal as AbortSignal | undefined;
  assert.ok(
    signal instanceof AbortSignal,
    "fetch должен получать AbortSignal (таймаут)",
  );
  assert.equal(
    signal?.aborted,
    false,
    "сразу после отправки сигнал не сработал",
  );
  await stop();
});

test("attachScreencastToClient: таймаут AbortSignal при POST — тест не падает (глотается, как и прочие сетевые ошибки)", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  });
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  fake.emit("Page.screencastFrame", { data: "x", sessionId: 1 });
  await Promise.resolve();
  await Promise.resolve();

  await stop();
  // Если мы дошли сюда без необработанного отказа/исключения — контракт соблюдён.
});

test("attachScreencastToClient: троттлинг режет частоту (~5 кадров/сек), но ack идёт всегда", async (t) => {
  const calls = mockFetch(t);
  const fake = fakeClient();
  t.mock.timers.enable({ apis: ["Date"] });

  const stop = await attachScreencastToClient(fake.client, ENV);

  // 10 кадров с шагом 50мс (= 500мс общей длительности, т.е. ~20 кадров/сек CDP)
  // при троттлинге до 200мс между отправками должно уйти не больше 3 POST'ов
  // (t=0, t=200, t=400) — а не 10.
  for (let i = 0; i < 10; i++) {
    fake.emit("Page.screencastFrame", { data: `frame-${i}`, sessionId: i });
    t.mock.timers.tick(50);
  }
  await Promise.resolve();

  const acks = fake.sent.filter((s) => s.method === "Page.screencastFrameAck");
  assert.equal(
    acks.length,
    10,
    "ack должен уйти на все 10 кадров несмотря на троттлинг",
  );
  assert.equal(calls.length, 3, "POST должен уйти не чаще, чем раз в ~200мс");

  // Дальше кадры реже, чем 200мс — троттлинг не должен их резать.
  t.mock.timers.tick(200);
  fake.emit("Page.screencastFrame", { data: "frame-slow", sessionId: 99 });
  await Promise.resolve();
  assert.equal(
    calls.length,
    4,
    "кадр с достаточным интервалом должен пройти троттлинг",
  );

  await stop();
});

test("attachScreencastToClient: frameNo — сквозной счётчик по фактически отправленным кадрам", async (t) => {
  const calls = mockFetch(t);
  const fake = fakeClient();
  t.mock.timers.enable({ apis: ["Date"] });

  const stop = await attachScreencastToClient(fake.client, ENV);
  for (let i = 0; i < 3; i++) {
    fake.emit("Page.screencastFrame", { data: `f${i}`, sessionId: i });
    t.mock.timers.tick(200); // достаточный интервал — троттлинг не режет
  }
  await Promise.resolve();

  const frameNos = calls.map(
    (c) => (JSON.parse(c.init.body as string) as { frameNo: number }).frameNo,
  );
  assert.deepEqual(frameNos, [1, 2, 3]);

  await stop();
});

test("attachScreencastToClient: stop() отписывает слушатель, шлёт Page.stopScreencast и detach", async (t) => {
  mockFetch(t);
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  assert.equal(fake.listenerCount("Page.screencastFrame"), 1);

  await stop();

  assert.equal(
    fake.listenerCount("Page.screencastFrame"),
    0,
    "должен отписаться",
  );
  assert.ok(
    fake.sent.some((s) => s.method === "Page.stopScreencast"),
    "должен вызвать Page.stopScreencast",
  );
  assert.equal(fake.detachCalls, 1, "должен закрыть CDP-сессию (detach)");

  // После stop() кадры больше не должны ни ack'аться, ни отправляться.
  const sentBefore = fake.sent.length;
  fake.emit("Page.screencastFrame", { data: "late", sessionId: 123 });
  await Promise.resolve();
  assert.equal(fake.sent.length, sentBefore, "после stop() кадры игнорируются");
});

test("attachScreencastToClient: сеть недоступна при POST — тест не падает (ошибка глотается)", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNREFUSED");
  });
  const fake = fakeClient();

  const stop = await attachScreencastToClient(fake.client, ENV);
  fake.emit("Page.screencastFrame", { data: "x", sessionId: 1 });
  await Promise.resolve();
  await Promise.resolve();

  await stop();
  // Если мы дошли сюда без необработанного отказа/исключения — контракт соблюдён.
});

test("attachScreencastToClient: Page.startScreencast падает — возвращает no-op stop, отписывается", async (t) => {
  mockFetch(t);
  const fake = fakeClient();
  fake.client.send = (async (method: string) => {
    if (method === "Page.startScreencast") {
      throw new Error("Target closed");
    }
    return {};
  }) as ScreencastClient["send"];

  const stop = await attachScreencastToClient(fake.client, ENV);
  assert.equal(
    fake.listenerCount("Page.screencastFrame"),
    0,
    "listener должен быть снят после неудачного старта",
  );
  await assert.doesNotReject(stop());
});

// ── withScreencast: обвязка, встроенная в оверрайд `page` web/admin/telegram ──
//
// Проверяем саму схему подключения (MAJOR из ревью): раньше это была отдельная
// auto-фикстура на base-тесте, из-за чего Playwright форсировал резолв `page`
// для КАЖДОГО теста проекта даже без QA_LIVE. Теперь `withScreencast` вызывается
// внутри уже существующего оверрайда `page` — значит CDP не трогается, пока
// сам оверрайд `page` не вызван (а он вызывается, только когда тест реально
// запрашивает `page` — как и раньше для cookie-consent/blockAnalytics и т.п.).

test("withScreencast: QA_LIVE≠1 — не трогает CDP, просто прокидывает page в use и не роняет тест", async () => {
  const page = {
    context: () => {
      throw new Error("newCDPSession не должен был вызываться при QA_LIVE≠1");
    },
  } as unknown as Page;

  let received: Page | undefined;
  await withScreencast(
    page,
    "chromium",
    async (p) => {
      received = p;
    },
    { ...ENV, live: false },
  );

  assert.equal(
    received,
    page,
    "use() должен получить именно ту page, что была передана",
  );
});

test("withScreencast: не-Chromium — не трогает CDP даже при QA_LIVE=1", async () => {
  const page = {
    context: () => {
      throw new Error("newCDPSession не должен был вызываться для не-Chromium");
    },
  } as unknown as Page;

  let called = false;
  await withScreencast(
    page,
    "firefox",
    async () => {
      called = true;
    },
    ENV,
  );

  assert.ok(called, "use() всё равно должен быть вызван");
});

test("withScreencast: QA_LIVE=1 + Chromium — цепляет screencast ПЕРЕД use() и отцепляет ПОСЛЕ", async (t) => {
  mockFetch(t);
  const fake = fakeClient();
  const page = {
    context: () => ({
      newCDPSession: async () => fake.client,
    }),
  } as unknown as Page;

  let usedWithPage: Page | undefined;
  await withScreencast(
    page,
    "chromium",
    async (p) => {
      usedWithPage = p;
      assert.ok(
        fake.sent.some((s) => s.method === "Page.startScreencast"),
        "screencast должен быть запущен ДО вызова use()",
      );
      assert.ok(
        !fake.sent.some((s) => s.method === "Page.stopScreencast"),
        "screencast НЕ должен быть остановлен, пока use() ещё выполняется",
      );
    },
    ENV,
  );

  assert.equal(usedWithPage, page);
  assert.ok(
    fake.sent.some((s) => s.method === "Page.stopScreencast"),
    "screencast должен быть остановлен ПОСЛЕ возврата из use()",
  );
  assert.equal(fake.detachCalls, 1, "CDP-сессия должна быть закрыта (detach)");
});

test("withScreencast: use() бросает — stop() всё равно вызывается (нет утечки input-поллера), ошибка пробрасывается", async (t) => {
  mockFetch(t);
  const fake = fakeClient();
  const page = {
    context: () => ({
      newCDPSession: async () => fake.client,
    }),
  } as unknown as Page;

  const boom = new Error("тест упал");
  await assert.rejects(
    () =>
      withScreencast(
        page,
        "chromium",
        async () => {
          throw boom;
        },
        ENV,
      ),
    (err) => err === boom,
    "исходная ошибка теста должна пробрасываться наружу",
  );

  // Несмотря на throw в use(), screencast остановлен и слушатель снят —
  // input-поллер (take-control) не течёт в следующий спек того же worker'а.
  assert.ok(
    fake.sent.some((s) => s.method === "Page.stopScreencast"),
    "stop() должен быть вызван даже при падении теста",
  );
  assert.equal(fake.detachCalls, 1, "CDP-сессия должна быть закрыта (detach)");
  assert.equal(
    fake.listenerCount("Page.screencastFrame"),
    0,
    "слушатель кадров должен быть снят (нет висящего поллинга)",
  );
});

/**
 * Юнит-тесты живого предпросмотра (CDP screencast, вариант A):
 * LiveHub (реестр кадров/подписчиков), collapseToLiveStage (раннер),
 * Runner.enqueue (персист RunDoc.live) и HTTP-роуты (frame/live SSE).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Response } from "express";
import { LiveHub, parseLiveFrame, parseLiveInput } from "../live/hub.js";
import {
  collapseToLiveStage,
  Runner,
  type RunStage,
} from "../runner/runner.js";
import { apiRouter } from "../http/api.js";
import { internalAuth } from "../http/internalAuth.js";
import type { Store } from "../store/mongo.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { FakeCollection } from "./fakeMongo.js";

// ── parseLiveFrame: валидация ──────────────────────────────────────────────

test("parseLiveFrame: валидные и невалидные тела", () => {
  assert.deepEqual(parseLiveFrame({ frameNo: 1, ts: 100, dataBase64: "AAA" }), {
    frameNo: 1,
    ts: 100,
    dataBase64: "AAA",
  });
  assert.equal(parseLiveFrame(null), null);
  assert.equal(parseLiveFrame("nope"), null);
  assert.equal(
    parseLiveFrame({ frameNo: "1", ts: 100, dataBase64: "AAA" }),
    null,
  );
  assert.equal(parseLiveFrame({ frameNo: 1, ts: 100, dataBase64: "" }), null);
  assert.equal(parseLiveFrame({ frameNo: 1, ts: 100 }), null);
});

// ── LiveHub: реестр кадров/подписчиков ─────────────────────────────────────

/** Лёгкий мок Express Response для юнит-тестов LiveHub (без HTTP). */
class FakeRes {
  chunks: string[] = [];
  ended = false;
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
  end(): void {
    this.ended = true;
  }
  // subscribe() навешивает res.on('error', ...) (см. MAJOR 3) — в моке не
  // нужен реальный EventEmitter, достаточно проглотить регистрацию.
  on(): void {}
}

test("LiveHub: publishFrame без активной сессии (нет begin) — no-op, запись не создаётся", () => {
  const hub = new LiveHub(2);
  const seq = 42;
  // Без begin(seq) публикация не должна падать и не должна создавать запись.
  hub.publishFrame(seq, { frameNo: 1, ts: 1, dataBase64: "A" });
  assert.equal(hub.subscriberCount(seq), 0);
});

test("LiveHub: лимит подписчиков на seq соблюдается", () => {
  const hub = new LiveHub(2);
  const seq = 43;
  hub.begin(seq);
  const r1 = new FakeRes();
  const r2 = new FakeRes();
  const r3 = new FakeRes();
  assert.equal(hub.subscribe(seq, r1 as unknown as Response), "ok");
  assert.equal(hub.subscribe(seq, r2 as unknown as Response), "ok");
  // Лимит 2 — третий подписчик отклоняется (сессия остаётся активной).
  assert.equal(hub.subscribe(seq, r3 as unknown as Response), "limit");
  assert.equal(hub.subscriberCount(seq), 2);
});

test("LiveHub: subscribe сразу отдаёт последний кадр", () => {
  const hub = new LiveHub();
  const seq = 5;
  hub.begin(seq);
  hub.publishFrame(seq, { frameNo: 1, ts: 100, dataBase64: "X" });
  const res = new FakeRes();
  const result = hub.subscribe(seq, res as unknown as Response);
  assert.equal(result, "ok");
  assert.equal(res.chunks.length, 1);
  assert.match(res.chunks[0]!, /^event: frame\ndata: /);
  assert.ok(res.chunks[0]!.includes('"frameNo":1'));
});

test("LiveHub: publishFrame рассылает всем текущим подписчикам", () => {
  const hub = new LiveHub();
  const seq = 6;
  hub.begin(seq);
  const r1 = new FakeRes();
  const r2 = new FakeRes();
  hub.subscribe(seq, r1 as unknown as Response);
  hub.subscribe(seq, r2 as unknown as Response);
  hub.publishFrame(seq, { frameNo: 2, ts: 200, dataBase64: "Y" });
  assert.equal(r1.chunks.length, 1);
  assert.equal(r2.chunks.length, 1);
});

test("LiveHub: unsubscribe убирает подписчика; end шлёт event:end, закрывает и чистит seq", () => {
  const hub = new LiveHub();
  const seq = 7;
  hub.begin(seq);
  const r1 = new FakeRes();
  hub.subscribe(seq, r1 as unknown as Response);
  hub.unsubscribe(seq, r1 as unknown as Response);
  assert.equal(hub.subscriberCount(seq), 0);

  const r2 = new FakeRes();
  hub.subscribe(seq, r2 as unknown as Response);
  hub.end(seq);
  assert.equal(r2.ended, true);
  assert.ok(r2.chunks.some((c) => c.startsWith("event: end")));
  // Состояние seq очищено — новый подписчик не увидит «протухший» кадр.
  assert.equal(hub.subscriberCount(seq), 0);
});

test("LiveHub: end на неизвестном seq — no-op", () => {
  const hub = new LiveHub();
  assert.doesNotThrow(() => hub.end(999));
});

// ── MAJOR 1: жизненный цикл begin/end — «зомби»-состояние не копится ───────

test("MAJOR 1: после end(seq) — publishFrame и subscribe НЕ создают запись заново", () => {
  const hub = new LiveHub();
  const seq = 501;
  hub.begin(seq);
  const r0 = new FakeRes();
  hub.subscribe(seq, r0 as unknown as Response);
  hub.end(seq);
  assert.equal(hub.subscriberCount(seq), 0);

  // Опоздавший fire-and-forget кадр от e2e-прогона, долетевший ПОСЛЕ
  // hub.end() — должен молча дропнуться, а не создавать запись в Map.
  hub.publishFrame(seq, { frameNo: 99, ts: 999, dataBase64: "LATE" });

  // Подписка на уже завершённый seq — немедленный event:end, без создания
  // записи. Если бы publishFrame выше создал запись заново, эта подписка
  // получила бы "ok" (и, возможно, «протухший» LATE-кадр) — проверяем именно
  // это как доказательство, что запись не создаётся.
  const late = new FakeRes();
  const result = hub.subscribe(seq, late as unknown as Response);
  assert.equal(result, "inactive");
  assert.equal(late.ended, true);
  assert.ok(late.chunks.some((c) => c.startsWith("event: end")));
  assert.equal(hub.subscriberCount(seq), 0);
});

test("MAJOR 1: seq без begin() (не live-прогон/не начат) — publishFrame/subscribe не создают запись", () => {
  const hub = new LiveHub();
  const seq = 502;
  // Никогда не вызывали begin(seq) — как для обычного (не-live) прогона.
  hub.publishFrame(seq, { frameNo: 1, ts: 1, dataBase64: "A" });

  const res = new FakeRes();
  const result = hub.subscribe(seq, res as unknown as Response);
  assert.equal(result, "inactive");
  assert.equal(res.ended, true);
  assert.ok(res.chunks.some((c) => c.startsWith("event: end")));
});

// ── MAJOR 3: необработанные ошибки res.write()/res.end() не валят процесс ──

test("MAJOR 3: res.write бросает при publishFrame — исключение не пробрасывается, подписчик снимается", () => {
  const hub = new LiveHub();
  const seq = 77;
  hub.begin(seq);
  const bad = {
    write(): boolean {
      throw new Error("socket hang up");
    },
    end(): void {},
    on(): void {},
  };
  assert.equal(hub.subscribe(seq, bad as unknown as Response), "ok");
  assert.equal(hub.subscriberCount(seq), 1);

  assert.doesNotThrow(() =>
    hub.publishFrame(seq, { frameNo: 1, ts: 1, dataBase64: "A" }),
  );
  // write упал — битый подписчик снят, чтобы не писать в него на каждом кадре.
  assert.equal(hub.subscriberCount(seq), 0);
});

test("MAJOR 3: res.write/res.end бросают при end() — исключение не пробрасывается, seq всё равно очищается", () => {
  const hub = new LiveHub();
  const seq = 78;
  hub.begin(seq);
  const bad = {
    write(): boolean {
      throw new Error("socket hang up");
    },
    end(): void {
      throw new Error("write after end");
    },
    on(): void {},
  };
  hub.subscribe(seq, bad as unknown as Response);
  assert.doesNotThrow(() => hub.end(seq));
  assert.equal(hub.subscriberCount(seq), 0);
});

// ── collapseToLiveStage: одна стадия для live-режима ───────────────────────

test("collapseToLiveStage: guest+auth сливаются в одну стадию, workers=1, --project=web-auth убирается при смешении с файлами", () => {
  const stages: RunStage[] = [
    { args: ["tests/web/g1.spec.ts"], workers: 4 },
    { args: ["tests/web/auth/a1.spec.ts", "--project=web-auth"], workers: 1 },
  ];
  const collapsed = collapseToLiveStage(stages);
  assert.equal(collapsed.workers, 1);
  assert.deepEqual(collapsed.args, [
    "tests/web/g1.spec.ts",
    "tests/web/auth/a1.spec.ts",
  ]);
});

test("collapseToLiveStage: чистые --project флаги (напр. suite=all) сохраняются как есть", () => {
  const stages: RunStage[] = [
    {
      args: ["--project=web-guest", "--project=admin", "--project=telegram"],
      workers: 4,
    },
    { args: ["--project=web-auth"], workers: 1 },
  ];
  const collapsed = collapseToLiveStage(stages);
  assert.equal(collapsed.workers, 1);
  assert.deepEqual(collapsed.args, [
    "--project=web-guest",
    "--project=admin",
    "--project=telegram",
    "--project=web-auth",
  ]);
});

test("collapseToLiveStage: сохраняет env стадий (напр. QA_CUSTOM_SCENARIOS_FILE)", () => {
  const stages: RunStage[] = [
    {
      args: ["tests/web/custom/custom-scenarios.spec.ts"],
      workers: 1,
      env: { QA_CUSTOM_SCENARIOS_FILE: "/tmp/x.json" },
    },
  ];
  const collapsed = collapseToLiveStage(stages);
  assert.deepEqual(collapsed.env, { QA_CUSTOM_SCENARIOS_FILE: "/tmp/x.json" });
});

test("collapseToLiveStage: сохраняет точный source импортированного test pack", () => {
  const stages: RunStage[] = [
    {
      args: ["tests/web/g1.spec.ts"],
      workers: 4,
      runtime: "source",
      source: { id: "example-product", version: "2026-08-04" },
    },
    {
      args: ["tests/web/g2.spec.ts"],
      workers: 4,
      runtime: "source",
      source: { id: "example-product", version: "2026-08-04" },
    },
  ];
  const collapsed = collapseToLiveStage(stages);
  assert.equal(collapsed.runtime, "source");
  assert.deepEqual(collapsed.source, {
    id: "example-product",
    version: "2026-08-04",
  });
});

// ── Runner.enqueue: персист RunDoc.live ─────────────────────────────────────

test("Runner.enqueue: live=true сохраняется в RunDoc", async () => {
  const runs = new FakeCollection();
  const store = {
    runs,
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new Runner(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });
  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    live: true,
    trigger: { type: "api" },
  });
  assert.equal(doc.live, true);
  assert.equal(runs.docs[0]?.live, true);
});

test("Runner.enqueue: live не задан — поле не сохраняется", async () => {
  const runs = new FakeCollection();
  const store = {
    runs,
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new Runner(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });
  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    trigger: { type: "api" },
  });
  assert.equal(doc.live, undefined);
  assert.equal("live" in runs.docs[0]!, false);
});

// ── HTTP: POST .../frame и GET .../live (SSE) ───────────────────────────────

/**
 * Поднимает express с internalAuth+apiRouter поверх свежего LiveHub.
 *
 * Стор — FakeCollection с `runs`: GET .../live (см. MAJOR 2) сверяется со
 * статусом прогона перед подпиской, поэтому тестам нужно заранее вставить
 * RunDoc нужного seq через `api.runs.insertOne(...)`.
 */
async function startLiveApi(secret: string): Promise<{
  url: string;
  live: LiveHub;
  runs: FakeCollection;
  close: () => Promise<void>;
}> {
  const live = new LiveHub();
  const runs = new FakeCollection();
  const app = express();
  app.use(
    "/api/v1/qa",
    internalAuth(secret),
    apiRouter({
      store: { runs } as unknown as Store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live,
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    live,
    runs,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Мутируемый буфер накопленного текста потока (между вызовами read()). */
interface StreamBuf {
  text: string;
}

/**
 * Читает один SSE-блок из потока (до `\n\n`), пропуская heartbeat-комментарии
 * (строки, начинающиеся с `:`). Возвращает null, если поток закрылся.
 */
async function readSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: InstanceType<typeof TextDecoder>,
  buf: StreamBuf,
): Promise<{ event: string; data: string } | null> {
  for (;;) {
    const sepIdx = buf.text.indexOf("\n\n");
    if (sepIdx === -1) {
      const { value, done } = await reader.read();
      if (done) return null;
      buf.text += decoder.decode(value, { stream: true });
      continue;
    }
    const block = buf.text.slice(0, sepIdx);
    buf.text = buf.text.slice(sepIdx + 2);
    if (block.startsWith(":")) continue; // heartbeat — пропускаем
    const lines = block.split("\n");
    const eventLine = lines.find((l) => l.startsWith("event:"));
    const dataLine = lines.find((l) => l.startsWith("data:"));
    return {
      event: eventLine ? eventLine.slice("event:".length).trim() : "message",
      data: dataLine ? dataLine.slice("data:".length).trim() : "",
    };
  }
}

test("POST .../frame: без секрета → 401", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const res = await fetch(`${api.url}/api/v1/qa/internal/runs/1/frame`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ frameNo: 1, ts: 1, dataBase64: "A" }),
    });
    assert.equal(res.status, 401);
  } finally {
    await api.close();
  }
});

test("POST .../frame: с секретом, но невалидное тело → 400", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const res = await fetch(`${api.url}/api/v1/qa/internal/runs/1/frame`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": "s3cr3t",
      },
      body: JSON.stringify({ frameNo: "oops" }),
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("GET .../live: без токена → 401", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/live`);
    assert.equal(res.status, 401);
  } finally {
    await api.close();
  }
});

test("SSE: при подключении сразу отдаётся последний известный кадр (?token=)", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({ seq: 7, status: "running" });
    api.live.begin(7); // раннер начинает live-сессию (см. MAJOR 1)

    const postRes = await fetch(`${api.url}/api/v1/qa/internal/runs/7/frame`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": "s3cr3t",
      },
      body: JSON.stringify({ frameNo: 1, ts: 111, dataBase64: "AAA" }),
    });
    assert.equal(postRes.status, 200);

    const sseRes = await fetch(`${api.url}/api/v1/qa/runs/7/live?token=s3cr3t`);
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("content-type"), "text/event-stream");

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf: StreamBuf = { text: "" };
    const first = await readSseEvent(reader, decoder, buf);
    assert.equal(first?.event, "frame");
    assert.deepEqual(JSON.parse(first!.data), {
      frameNo: 1,
      ts: 111,
      dataBase64: "AAA",
    });
    await reader.cancel();
  } finally {
    await api.close();
  }
});

test("SSE: новый кадр доставляется активному подписчику", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({ seq: 9, status: "running" });
    api.live.begin(9);

    const sseRes = await fetch(`${api.url}/api/v1/qa/runs/9/live?token=s3cr3t`);
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf: StreamBuf = { text: "" };

    await fetch(`${api.url}/api/v1/qa/internal/runs/9/frame`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": "s3cr3t",
      },
      body: JSON.stringify({ frameNo: 5, ts: 222, dataBase64: "BBB" }),
    });

    const ev = await readSseEvent(reader, decoder, buf);
    assert.equal(ev?.event, "frame");
    assert.deepEqual(JSON.parse(ev!.data), {
      frameNo: 5,
      ts: 222,
      dataBase64: "BBB",
    });
    await reader.cancel();
  } finally {
    await api.close();
  }
});

test("SSE: hub.end() шлёт event:end и закрывает поток", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({ seq: 11, status: "running" });
    api.live.begin(11);

    const sseRes = await fetch(
      `${api.url}/api/v1/qa/runs/11/live?token=s3cr3t`,
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf: StreamBuf = { text: "" };

    // Ждём, пока подписка гарантированно зарегистрируется на стороне сервера.
    while (api.live.subscriberCount(11) === 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    api.live.end(11);

    const ev = await readSseEvent(reader, decoder, buf);
    assert.equal(ev?.event, "end");
    const after = await reader.read();
    assert.equal(after.done, true);
  } finally {
    await api.close();
  }
});

// ── MAJOR 2: GET .../live сверяется со стором перед подпиской ──────────────

test("MAJOR 2: GET .../live на завершённый прогон (status=passed) сразу отдаёт event:end, без зависания", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    // Реальный сценарий: прогон уже закончился (раннер вызвал hub.end()),
    // панель делает reconnect EventSource на тот же seq.
    await api.runs.insertOne({ seq: 21, status: "passed" });

    const sseRes = await fetch(
      `${api.url}/api/v1/qa/runs/21/live?token=s3cr3t`,
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf: StreamBuf = { text: "" };

    const ev = await readSseEvent(reader, decoder, buf);
    assert.equal(ev?.event, "end");
    const after = await reader.read();
    assert.equal(after.done, true);
  } finally {
    await api.close();
  }
});

test("MAJOR 2: GET .../live на несуществующий run сразу отдаёт event:end, без зависания", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const sseRes = await fetch(
      `${api.url}/api/v1/qa/runs/999/live?token=s3cr3t`,
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf: StreamBuf = { text: "" };

    const ev = await readSseEvent(reader, decoder, buf);
    assert.equal(ev?.event, "end");
    const after = await reader.read();
    assert.equal(after.done, true);
  } finally {
    await api.close();
  }
});

// ── MAJOR 1 (HTTP): опоздавший кадр после завершения прогона ───────────────

test("MAJOR 1 (HTTP): POST .../frame после hub.end() отвечает ok, но кадр молча дропается (запись не создаётся)", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({ seq: 31, status: "running" });
    api.live.begin(31);
    api.live.end(31); // раннер уже завершил live-сессию

    const postRes = await fetch(`${api.url}/api/v1/qa/internal/runs/31/frame`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": "s3cr3t",
      },
      body: JSON.stringify({ frameNo: 1, ts: 1, dataBase64: "LATE" }),
    });
    // Ручка приёма кадров не знает о статусе прогона (fire-and-forget от
    // репортера) — отвечает 200 как обычно, но LiveHub кадр дропает.
    assert.equal(postRes.status, 200);
    assert.equal(api.live.subscriberCount(31), 0);
  } finally {
    await api.close();
  }
});

// ── parseLiveInput: валидация команд обратного канала ввода (take-control) ──

test("parseLiveInput: mouse — валидный клик, координаты клампятся в [0,1]", () => {
  assert.deepEqual(
    parseLiveInput({ type: "mouse", action: "click", x: 0.5, y: 0.25 }),
    { type: "mouse", action: "click", x: 0.5, y: 0.25 },
  );
  // Координаты за пределами [0,1] клампятся.
  assert.deepEqual(
    parseLiveInput({ type: "mouse", action: "move", x: 1.7, y: -0.3 }),
    { type: "mouse", action: "move", x: 1, y: 0 },
  );
  // Кнопка пробрасывается, если валидна.
  assert.deepEqual(
    parseLiveInput({
      type: "mouse",
      action: "down",
      x: 0.1,
      y: 0.2,
      button: "right",
    }),
    { type: "mouse", action: "down", x: 0.1, y: 0.2, button: "right" },
  );
});

test("parseLiveInput: mouse — невалидные тела → null", () => {
  assert.equal(
    parseLiveInput({ type: "mouse", action: "nope", x: 0.5, y: 0.5 }),
    null,
  );
  assert.equal(
    parseLiveInput({ type: "mouse", action: "click", x: "0.5", y: 0.5 }),
    null,
  );
  assert.equal(
    parseLiveInput({ type: "mouse", action: "click", x: 0.5 }),
    null,
  );
});

test("parseLiveInput: key — text либо key, хотя бы одно непустое", () => {
  assert.deepEqual(parseLiveInput({ type: "key", text: "a" }), {
    type: "key",
    text: "a",
  });
  assert.deepEqual(parseLiveInput({ type: "key", key: "Enter" }), {
    type: "key",
    key: "Enter",
  });
  assert.equal(parseLiveInput({ type: "key" }), null);
  assert.equal(parseLiveInput({ type: "key", text: "", key: "" }), null);
});

test("parseLiveInput: scroll — deltaY обязателен, deltaX опционален; координаты клампятся", () => {
  assert.deepEqual(
    parseLiveInput({ type: "scroll", x: 0.5, y: 0.5, deltaY: 120 }),
    { type: "scroll", x: 0.5, y: 0.5, deltaY: 120 },
  );
  assert.deepEqual(
    parseLiveInput({
      type: "scroll",
      x: 0.5,
      y: 0.5,
      deltaY: 120,
      deltaX: -40,
    }),
    { type: "scroll", x: 0.5, y: 0.5, deltaY: 120, deltaX: -40 },
  );
  assert.equal(parseLiveInput({ type: "scroll", x: 0.5, y: 0.5 }), null);
});

test("parseLiveInput: неизвестный тип / не-объект → null", () => {
  assert.equal(parseLiveInput({ type: "wat" }), null);
  assert.equal(parseLiveInput(null), null);
  assert.equal(parseLiveInput("mouse"), null);
});

// ── LiveHub: буфер команд ввода (pushInput/drainInput) ─────────────────────

test("LiveHub: pushInput без активной сессии (нет begin) → false, drainInput пуст", () => {
  const hub = new LiveHub();
  const seq = 601;
  assert.equal(hub.pushInput(seq, { type: "key", text: "a" }), false);
  assert.deepEqual(hub.drainInput(seq), []);
});

test("LiveHub: pushInput после begin копит команды; drainInput возвращает и очищает", () => {
  const hub = new LiveHub();
  const seq = 602;
  hub.begin(seq);
  assert.equal(
    hub.pushInput(seq, { type: "mouse", action: "click", x: 0.1, y: 0.2 }),
    true,
  );
  assert.equal(hub.pushInput(seq, { type: "key", text: "x" }), true);
  const drained = hub.drainInput(seq);
  assert.equal(drained.length, 2);
  assert.deepEqual(drained[0], {
    type: "mouse",
    action: "click",
    x: 0.1,
    y: 0.2,
  });
  // Повторный дренаж — буфер уже пуст.
  assert.deepEqual(hub.drainInput(seq), []);
});

test("LiveHub: end(seq) очищает буфер ввода — pushInput снова false", () => {
  const hub = new LiveHub();
  const seq = 603;
  hub.begin(seq);
  hub.pushInput(seq, { type: "key", text: "a" });
  hub.end(seq);
  assert.equal(hub.pushInput(seq, { type: "key", text: "b" }), false);
  assert.deepEqual(hub.drainInput(seq), []);
});

test("LiveHub: буфер ввода ограничен сверху (дропаются старые команды)", () => {
  const hub = new LiveHub();
  const seq = 604;
  hub.begin(seq);
  // Кладём заведомо больше лимита (MAX_INPUT_QUEUE=500).
  for (let i = 0; i < 700; i++) {
    hub.pushInput(seq, { type: "scroll", x: 0.5, y: 0.5, deltaY: i });
  }
  const drained = hub.drainInput(seq);
  assert.equal(drained.length, 500, "буфер не должен превышать лимит");
  // Остаться должны САМЫЕ СВЕЖИЕ: последняя команда — deltaY=699.
  const last = drained[drained.length - 1];
  assert.equal(last?.type === "scroll" ? last.deltaY : null, 699);
});

// ── HTTP: POST .../runs/:seq/input и GET .../internal/runs/:seq/input ───────

test("POST .../input: без токена → 401", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "key", text: "a" }),
    });
    assert.equal(res.status, 401);
  } finally {
    await api.close();
  }
});

test("POST .../input: с токеном, невалидная команда → 400", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    const res = await fetch(`${api.url}/api/v1/qa/runs/1/input?token=s3cr3t`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "wat" }),
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("POST .../input (?token=) кладёт команду; GET .../internal/.../input (secret) дренит её", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({
      seq: 55,
      suite: "daily",
      env: "dev",
      platforms: "",
      trigger: { type: "api" },
      status: "running",
      createdAt: new Date(),
    });
    api.live.begin(55);

    const postRes = await fetch(
      `${api.url}/api/v1/qa/runs/55/input?token=s3cr3t`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "mouse",
          action: "click",
          x: 0.4,
          y: 0.6,
        }),
      },
    );
    assert.equal(postRes.status, 200);
    assert.deepEqual(await postRes.json(), { ok: true });

    const getRes = await fetch(`${api.url}/api/v1/qa/internal/runs/55/input`, {
      headers: { "x-internal-secret": "s3cr3t" },
    });
    assert.equal(getRes.status, 200);
    assert.deepEqual(await getRes.json(), {
      commands: [{ type: "mouse", action: "click", x: 0.4, y: 0.6 }],
    });

    // Повторный дренаж — буфер уже пуст.
    const getRes2 = await fetch(`${api.url}/api/v1/qa/internal/runs/55/input`, {
      headers: { "x-internal-secret": "s3cr3t" },
    });
    assert.deepEqual(await getRes2.json(), { commands: [] });
  } finally {
    await api.close();
  }
});

test("POST .../input: нет активной live-сессии → ok:false (управление недоступно)", async () => {
  const api = await startLiveApi("s3cr3t");
  try {
    await api.runs.insertOne({
      seq: 77,
      suite: "daily",
      env: "dev",
      platforms: "",
      trigger: { type: "api" },
      status: "running",
      createdAt: new Date(),
    });
    // begin(seq) НЕ вызывали — сессии нет.
    const postRes = await fetch(
      `${api.url}/api/v1/qa/runs/77/input?token=s3cr3t`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "key", text: "a" }),
      },
    );
    assert.equal(postRes.status, 200);
    assert.deepEqual(await postRes.json(), { ok: false });
  } finally {
    await api.close();
  }
});

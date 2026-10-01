/**
 * Юнит-тесты HTTP-нагрузочного раннера (задача #34).
 *
 * Запуск: `npm run test:unit --workspace @qa/e2e`. Реальных сетевых вызовов
 * НЕТ: `stats.ts` — чистые функции, `config.ts` проверяется на известных
 * env-словарях, а один сквозной тест раннера использует ИНЪЕЦИРОВАННЫЙ
 * фейковый `fetch` (см. `LoadDeps`) — ни разу не обращается к реальной сети
 * или реальному хосту.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { percentile, summarize } from "../load/stats";
import {
  assertTargetSafety,
  isRemoteHost,
  MAX_CONCURRENCY,
  parseConcurrency,
  readLoadConfig,
} from "../load/config";
import { runLoad } from "../load/runner";

// ─── stats.ts ────────────────────────────────────────────────────────────────

test("percentile: отсортированный массив 1..10 (nearest-rank)", () => {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(arr, 0), 1);
  assert.equal(percentile(arr, 50), 5);
  assert.equal(percentile(arr, 90), 9);
  assert.equal(percentile(arr, 95), 10);
  assert.equal(percentile(arr, 99), 10);
  assert.equal(percentile(arr, 100), 10);
});

test("percentile: пустой массив -> 0", () => {
  assert.equal(percentile([], 50), 0);
});

test("summarize: известный массив латентностей 10..100", () => {
  const s = summarize([100, 10, 50, 20, 90, 30, 80, 40, 70, 60]); // не отсортирован специально
  assert.equal(s.min, 10);
  assert.equal(s.max, 100);
  assert.equal(s.mean, 55);
  assert.equal(s.p50, 50);
  assert.equal(s.p90, 90);
  assert.equal(s.p95, 100);
  assert.equal(s.p99, 100);
});

test("summarize: пустой массив -> все поля 0 (без NaN)", () => {
  assert.deepEqual(summarize([]), {
    p50: 0,
    p90: 0,
    p95: 0,
    p99: 0,
    min: 0,
    max: 0,
    mean: 0,
  });
});

// ─── config.ts: прод-предохранитель ────────────────────────────────────────

test("remote guard classifies every non-loopback hostname conservatively", () => {
  for (const host of [
    "example.test",
    "dev.example.test",
    "LOCALHOST.example.test",
    "192.168.1.1",
  ])
    assert.equal(isRemoteHost(host), true);
  for (const host of ["localhost", "LOCALHOST.", "127.0.0.1", "[::1]"])
    assert.equal(isRemoteHost(host), false);
});
test("remote load requires explicit opt-in; loopback does not", () => {
  assert.throws(
    () => assertTargetSafety("https://example.test", false),
    /QA_LOAD_ALLOW_REMOTE/,
  );
  assert.doesNotThrow(() => assertTargetSafety("https://example.test", true));
  assert.doesNotThrow(() => assertTargetSafety("http://localhost:4174", false));
});
test("load target rejects invalid URLs, other protocols and embedded credentials", () => {
  for (const target of [
    "not-a-url",
    "ftp://localhost",
    `https://${["synthetic-user", "synthetic-pass"].join(":")}@example.test`,
  ])
    assert.throws(() => assertTargetSafety(target, true), /QA_LOAD_URL/);
});

// ─── config.ts: readLoadConfig ──────────────────────────────────────────────

test("readLoadConfig: без QA_LOAD_URL — бросает (нет дефолтного хоста)", () => {
  assert.throws(() => readLoadConfig({}), /QA_LOAD_URL/);
});

test("readLoadConfig: прод-хост без QA_LOAD_ALLOW_REMOTE — бросает", () => {
  assert.throws(() =>
    readLoadConfig({ QA_LOAD_URL: "https://remote.example.test/" }),
  );
});

test("readLoadConfig: прод-хост с QA_LOAD_ALLOW_REMOTE=1 — проходит", () => {
  const c = readLoadConfig({
    QA_LOAD_URL: "https://remote.example.test/",
    QA_LOAD_ALLOW_REMOTE: "1",
  });
  assert.equal(c.url, "https://remote.example.test/");
});

test("readLoadConfig: дефолты для не-прод хоста", () => {
  const c = readLoadConfig({ QA_LOAD_URL: "http://127.0.0.1:4174/" });
  assert.equal(c.method, "GET");
  assert.deepEqual(c.headers, {});
  assert.equal(c.body, undefined);
  assert.equal(c.concurrency, 5);
  assert.equal(c.durationSec, 10);
  assert.equal(c.iterations, undefined);
  assert.equal(c.warmup, 0);
  assert.equal(c.timeoutMs, 15000);
  assert.equal(c.maxErrorRate, undefined);
});

test("readLoadConfig: QA_LOAD_ITERATIONS перекрывает QA_LOAD_DURATION_SEC", () => {
  const c = readLoadConfig({
    QA_LOAD_URL: "http://127.0.0.1:4174/",
    QA_LOAD_ITERATIONS: "50",
    QA_LOAD_DURATION_SEC: "999",
  });
  assert.equal(c.iterations, 50);
  assert.equal(c.durationSec, undefined);
});

test("readLoadConfig: concurrency > MAX_CONCURRENCY — бросает (предохранитель от DoS)", () => {
  assert.throws(() =>
    readLoadConfig({
      QA_LOAD_URL: "http://127.0.0.1:4174/",
      QA_LOAD_CONCURRENCY: String(MAX_CONCURRENCY + 1),
    }),
  );
});

test("readLoadConfig: QA_LOAD_HEADERS/QA_LOAD_BODY/QA_LOAD_METHOD парсятся", () => {
  const c = readLoadConfig({
    QA_LOAD_URL: "http://127.0.0.1:4174/",
    QA_LOAD_METHOD: "post",
    QA_LOAD_HEADERS: '{"X-Test":"1","X-N":42}',
    QA_LOAD_BODY: '{"a":1}',
  });
  assert.equal(c.method, "POST");
  assert.deepEqual(c.headers, { "X-Test": "1", "X-N": "42" });
  assert.equal(c.body, '{"a":1}');
});

test("readLoadConfig: невалидный JSON в QA_LOAD_HEADERS — бросает", () => {
  assert.throws(() =>
    readLoadConfig({
      QA_LOAD_URL: "http://127.0.0.1:4174/",
      QA_LOAD_HEADERS: "{not json",
    }),
  );
});

test("parseConcurrency: 0 / отрицательное / нечисловое — бросает", () => {
  assert.throws(() => parseConcurrency("0"));
  assert.throws(() => parseConcurrency("-1"));
  assert.throws(() => parseConcurrency("abc"));
  assert.throws(() => parseConcurrency("1.5"));
});

test("parseConcurrency: 200 (граница MAX_CONCURRENCY) — проходит", () => {
  assert.equal(parseConcurrency(String(MAX_CONCURRENCY)), MAX_CONCURRENCY);
});

// ─── runner.ts: сквозной тест с ИНЪЕЦИРОВАННЫМ фейковым fetch (без сети) ────

test("runLoad: с фейковым fetch считает ok/http-error/error и не трогает сеть", async () => {
  let call = 0;
  // Фейковая реализация fetch: НИКОГДА не обращается к реальной сети/хосту.
  const fakeFetch = (async (
    _input: string | URL | Request,
    _init?: RequestInit,
  ) => {
    call += 1;
    if (call % 3 === 0) {
      throw new Error("симулированная сетевая ошибка");
    }
    const status = call % 3 === 1 ? 200 : 500;
    return new Response(null, { status });
  }) as unknown as typeof fetch;

  let clock = 0;
  const fakeNow = () => {
    clock += 1;
    return clock;
  };

  const result = await runLoad(
    {
      url: "http://fake.invalid/qa-load-test", // фейковый хост, никогда реально не резолвится
      method: "GET",
      headers: {},
      concurrency: 2,
      iterations: 9,
      warmup: 0,
      timeoutMs: 1000,
    },
    { fetchImpl: fakeFetch, now: fakeNow },
  );

  assert.equal(result.totalRequests, 9);
  assert.equal(result.okCount, 3);
  assert.equal(result.httpErrorCount, 3);
  assert.equal(result.networkErrorCount, 3);
  assert.equal(result.errorCount, 6);
  assert.ok(Math.abs(result.errorRate - 6 / 9) < 1e-9);
  assert.equal(result.latency.min >= 0, true);
});

test("runLoad: warmup не попадает в измеряемую статистику", async () => {
  let totalCalls = 0;
  const fakeFetch = (async () => {
    totalCalls += 1;
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;

  const result = await runLoad(
    {
      url: "http://fake.invalid/qa-load-test",
      method: "GET",
      headers: {},
      concurrency: 1,
      iterations: 3,
      warmup: 2,
      timeoutMs: 1000,
    },
    { fetchImpl: fakeFetch, now: () => Date.now() },
  );

  // 2 прогревочных + 3 измеряемых = 5 фактических вызовов fetch...
  assert.equal(totalCalls, 5);
  // ...но в результат попали только 3 измеряемых.
  assert.equal(result.totalRequests, 3);
  assert.equal(result.okCount, 3);
});

test("load requests reject redirects instead of following an unapproved target", async () => {
  const config = readLoadConfig({
    QA_LOAD_URL: "http://127.0.0.1:4174",
    QA_LOAD_ITERATIONS: "1",
    QA_LOAD_CONCURRENCY: "1",
  });
  const result = await runLoad(config, {
    fetchImpl: (async (_url, init) => {
      assert.equal(init?.redirect, "error");
      throw new TypeError("Redirect refused");
    }) as typeof fetch,
  });
  assert.equal(result.networkErrorCount, 1);
  assert.equal(result.totalRequests, 1);
});

/**
 * Юнит-тесты «ИИ-диагноз v2»: структурный парсинг ответа LLM (валидный JSON /
 * ретрай на невалидном / фолбэк на текст), сборка богатого контекста
 * (perTest error + хвост run_events + диф с прошлым прогоном), авто-триггер
 * диагноза упавших тестов при завершении прогона (идемпотентно, без LLM —
 * no-op) и HTTP-контракт `POST /ai/diagnose` (кэш / ?force / 503).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ObjectId } from "mongodb";

import { apiRouter } from "../http/api.js";
import { diagnoseTest } from "../llm/diagnose.js";
import { buildDiagnoseContext } from "../llm/diagnoseContext.js";
import { runAutoDiagnose } from "../llm/autoDiagnose.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import type { Store } from "../store/mongo.js";
import type { RunDoc, RunTestResult } from "../store/types.js";
import { FakeCollection, type Doc } from "./fakeMongo.js";

/** Fake LLM-клиент: возвращает заранее заданные ответы по очереди. */
function fakeLlm(replies: string[]): LlmClient & { calls: LlmCompleteOpts[] } {
  const calls: LlmCompleteOpts[] = [];
  let i = 0;
  return {
    calls,
    async complete(opts: LlmCompleteOpts): Promise<string> {
      calls.push(opts);
      return replies[Math.min(i++, replies.length - 1)] ?? "";
    },
    modelName(): string {
      return "fake-model";
    },
  };
}

/** Минимальный тест для diagnoseTest (без rich-контекста). */
function baseTest(): RunTestResult {
  return {
    title: "Чат: ответ бота",
    project: "web-guest",
    status: "failed",
    durationMs: 1000,
    error: "Timeout 30000ms exceeded ожидания ответа бота",
  };
}

// ── diagnoseTest: структурный парсинг ───────────────────────────────────────

test("diagnoseTest: валидный JSON с первой попытки → структурные поля + summary, без ретрая", async () => {
  const llm = fakeLlm([
    JSON.stringify({
      cause: "LLM-оркестратор не ответил вовремя",
      failedStep: "chat_expect_reply",
      suggestion: "Проверить логи llm-orchestrator за это время",
      confidence: "high",
      likelyKnownIssue: false,
    }),
  ]);

  const result = await diagnoseTest(llm, { test: baseTest(), env: "dev" });

  assert.equal(llm.calls.length, 1, "ретрай не нужен");
  assert.equal(result.structured, true);
  assert.equal(result.cause, "LLM-оркестратор не ответил вовремя");
  assert.equal(result.failedStep, "chat_expect_reply");
  assert.equal(result.confidence, "high");
  assert.equal(result.likelyKnownIssue, false);
  assert.ok(result.summary.includes("LLM-оркестратор"));
  assert.ok(result.summary.includes("Проверить логи"));
});

test("diagnoseTest: невалидный JSON первой попыткой → ретрай → валиден со второй", async () => {
  const llm = fakeLlm([
    "это не JSON, а простыня текста без фигурных скобок вовсе",
    JSON.stringify({
      cause: "c",
      failedStep: "",
      suggestion: "s",
      confidence: "medium",
      likelyKnownIssue: true,
    }),
  ]);

  const result = await diagnoseTest(llm, { test: baseTest(), env: "dev" });

  assert.equal(llm.calls.length, 2, "должен быть ровно один ретрай");
  // Второй вызов — с явным указанием на невалидность предыдущего ответа.
  assert.ok(
    String(llm.calls[1]?.messages.at(-1)?.content).includes("невалиден"),
  );
  assert.equal(result.structured, true);
  assert.equal(result.confidence, "medium");
  assert.equal(result.likelyKnownIssue, true);
  assert.equal(result.failedStep, "");
});

test("diagnoseTest: не хватает обязательного поля → тоже считается невалидным (ретрай)", async () => {
  const llm = fakeLlm([
    JSON.stringify({ cause: "c", suggestion: "s" }), // нет confidence/likelyKnownIssue
    JSON.stringify({
      cause: "c2",
      failedStep: "шаг",
      suggestion: "s2",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);

  const result = await diagnoseTest(llm, { test: baseTest(), env: "dev" });

  assert.equal(llm.calls.length, 2);
  assert.equal(result.structured, true);
  assert.equal(result.cause, "c2");
});

test("diagnoseTest: невалидный JSON дважды подряд → фолбэк на текстовый диагноз, НЕ бросает", async () => {
  const llm = fakeLlm([
    "мусор №1, вообще не JSON",
    "мусор №2 — тоже без валидной структуры",
  ]);

  const result = await diagnoseTest(llm, { test: baseTest(), env: "dev" });

  assert.equal(llm.calls.length, 2);
  assert.equal(result.structured, false);
  assert.equal(result.summary, "мусор №2 — тоже без валидной структуры");
  assert.equal(result.cause, "");
  assert.equal(result.confidence, "low");
  assert.equal(result.likelyKnownIssue, false);
});

test("diagnoseTest: дайджест браузерной наблюдаемости (задача #19) попадает в промпт модели", async () => {
  const llm = fakeLlm([
    JSON.stringify({
      cause: "c",
      failedStep: "",
      suggestion: "s",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);

  await diagnoseTest(llm, {
    test: baseTest(),
    env: "dev",
    browserDigest: {
      consoleErrors: [
        { text: "TypeError: cannot read x", location: "app.js:42" },
      ],
      networkFailures: [
        { method: "GET", url: "https://api.example.com/chat", status: 500 },
      ],
    },
  });

  const prompt = String(llm.calls[0]?.messages.at(-1)?.content);
  assert.ok(prompt.includes("Ошибки консоли браузера"));
  assert.ok(prompt.includes("TypeError: cannot read x"));
  assert.ok(prompt.includes("app.js:42"));
  assert.ok(prompt.includes("Неуспешные сетевые запросы браузера"));
  assert.ok(prompt.includes("https://api.example.com/chat"));
  assert.ok(prompt.includes("500"));
});

test("diagnoseTest: пустой дайджест (или отсутствующий) — секции наблюдаемости в промпт не попадают", async () => {
  const llm = fakeLlm([
    JSON.stringify({
      cause: "c",
      failedStep: "",
      suggestion: "s",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);

  await diagnoseTest(llm, {
    test: baseTest(),
    env: "dev",
    browserDigest: { consoleErrors: [], networkFailures: [] },
  });

  const prompt = String(llm.calls[0]?.messages.at(-1)?.content);
  assert.ok(!prompt.includes("Ошибки консоли браузера"));
  assert.ok(!prompt.includes("Неуспешные сетевые запросы браузера"));
});

// ── buildDiagnoseContext: perTest error + хвост run_events + диф ───────────

/** Store из FakeCollection для тестов сборки контекста / авто-триггера. */
function makeStore(): {
  store: Store;
  runs: FakeCollection;
  runEvents: FakeCollection;
  knownIssues: FakeCollection;
  aiDiagnoses: FakeCollection;
} {
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  const knownIssues = new FakeCollection();
  const aiDiagnoses = new FakeCollection();
  const store = {
    runs,
    runEvents,
    knownIssues,
    aiDiagnoses,
  } as unknown as Store;
  return { store, runs, runEvents, knownIssues, aiDiagnoses };
}

/** Прогон-заготовка (без perTest — проставляется в конкретном тесте). */
function makeRun(overrides: Partial<RunDoc> = {}): RunDoc {
  return {
    seq: 6,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "cron" },
    status: "failed",
    createdAt: new Date(),
    ...overrides,
  };
}

test("buildDiagnoseContext: perTest error + хвост run_events + regression (было зелёным)", async () => {
  const { store, runs, runEvents } = makeStore();

  // Прошлый прогон той же suite+env: тест ПРОХОДИЛ.
  runs.docs.push({
    _id: new ObjectId(),
    ...makeRun({
      seq: 5,
      status: "passed",
      perTest: [
        {
          title: "Тест A",
          project: "web-guest",
          status: "passed",
          durationMs: 10,
        },
      ],
    }),
  });

  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "Element not found: chat input",
  };
  const run = makeRun({ seq: 6, perTest: [failingTest] });

  // Журнал шагов ИМЕННО этого теста (плюс шум от другого теста/проекта —
  // не должен попасть в хвост).
  runEvents.docs.push(
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "test-begin",
      payload: { title: "Тест A", project: "web-guest" },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "step-end",
      payload: {
        testTitle: "Тест A",
        project: "web-guest",
        title: "Открыть чат",
        category: "test.step",
        durationMs: 5,
        depth: 0,
      },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "step-end",
      payload: {
        testTitle: "Другой тест",
        project: "web-guest",
        title: "Шум от другого теста — не должен попасть в хвост",
        category: "test.step",
        durationMs: 1,
        depth: 0,
      },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "step-end",
      payload: {
        testTitle: "Тест A",
        project: "web-guest",
        title: "Найти поле ввода чата",
        category: "pw:api",
        durationMs: 5,
        depth: 0,
        error: "Element not found: chat input",
      },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "test-end",
      payload: {
        title: "Тест A",
        project: "web-guest",
        status: "failed",
        durationMs: 20,
        error: "Element not found: chat input",
      },
    },
  );

  const ctx = await buildDiagnoseContext(store, run, failingTest);

  // perTest error/status — на месте.
  assert.equal(ctx.test.error, "Element not found: chat input");
  assert.equal(ctx.test.status, "failed");

  // Хвост run_events: ровно 4 события ЭТОГО теста (шум от «Другого теста» отфильтрован).
  assert.equal(ctx.stepsTail?.length, 4);
  assert.deepEqual(
    ctx.stepsTail?.map((s) => s.type),
    ["test-begin", "step-end", "step-end", "test-end"],
  );
  assert.equal(
    ctx.stepsTail?.some((s) => s.title.includes("Шум от другого теста")),
    false,
  );
  assert.equal(ctx.stepsTail?.[2]?.error, "Element not found: chat input");

  // Диф с прошлым прогоном: тест был passed → регресс.
  assert.equal(ctx.regression?.kind, "regression");
  assert.equal(ctx.regression?.prevRunSeq, 5);
});

test("buildDiagnoseContext: тест падал и в прошлом прогоне → давний баг (longstanding)", async () => {
  const { store, runs } = makeStore();
  runs.docs.push({
    _id: new ObjectId(),
    ...makeRun({
      seq: 5,
      status: "failed",
      perTest: [
        {
          title: "Тест A",
          project: "web-guest",
          status: "failed",
          durationMs: 10,
          error: "тот же баг",
        },
      ],
    }),
  });
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "тот же баг",
  };
  const run = makeRun({ seq: 6, perTest: [failingTest] });

  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(ctx.regression?.kind, "longstanding");
  assert.equal(ctx.regression?.prevRunSeq, 5);
});

test("buildDiagnoseContext: нет прошлого прогона suite+env → regression.kind=unknown", async () => {
  const { store } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  const run = makeRun({ seq: 1, perTest: [failingTest] });

  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(ctx.regression?.kind, "unknown");
  assert.equal(ctx.regression?.prevRunSeq, undefined);
  assert.deepEqual(ctx.stepsTail, []);
});

test("buildDiagnoseContext: известная активная проблема теста подмешивается в контекст", async () => {
  const { store, knownIssues } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  knownIssues.docs.push({
    _id: new ObjectId(),
    testId: "Тест A::web-guest",
    reason: "флакует на CI из-за медленного гостевого лимита",
    active: true,
    createdAt: new Date(),
  });
  const run = makeRun({ seq: 1, perTest: [failingTest] });

  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(
    ctx.knownIssue?.reason,
    "флакует на CI из-за медленного гостевого лимита",
  );
});

test("buildDiagnoseContext: regression и known issue не пересекают проекты", async () => {
  const { store, runs, knownIssues } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  runs.docs.push({
    _id: new ObjectId(),
    ...makeRun({
      seq: 5,
      projectId: "project-b",
      status: "passed",
      perTest: [{ ...failingTest, status: "passed" }],
    }),
  });
  knownIssues.docs.push({
    _id: new ObjectId(),
    projectId: "project-b",
    testId: "Тест A::web-guest",
    reason: "чужая проблема",
    active: true,
    createdAt: new Date(),
  });
  const run = makeRun({
    seq: 6,
    projectId: "project-a",
    perTest: [failingTest],
  });

  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(ctx.regression?.kind, "unknown");
  assert.equal(ctx.knownIssue, undefined);
});

// ── buildDiagnoseContext: дайджест браузерной наблюдаемости (задача #19) ───

test("buildDiagnoseContext: дайджест — console errors (без log/warn) + failed/non-2xx network (без 2xx), шум из другого прогона отфильтрован", async () => {
  const { store, runEvents } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  const run = makeRun({ seq: 6, perTest: [failingTest] });

  runEvents.docs.push(
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "console",
      payload: { level: "error", text: "TypeError: cannot read x" },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "console",
      payload: { level: "log", text: "просто шум" },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "console",
      payload: { level: "warn", text: "deprecated API" },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        status: 200,
      },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "network",
      payload: {
        method: "GET",
        url: "https://api.example.com/chat",
        status: 500,
      },
    },
    {
      _id: new ObjectId(),
      seq: 6,
      ts: new Date(),
      type: "network",
      payload: {
        method: "POST",
        url: "https://api.example.com/x",
        failed: true,
        errorText: "net::ERR_CONNECTION_REFUSED",
      },
    },
    // Шум из другого прогона (seq=5) — не должен попасть в дайджест seq=6.
    {
      _id: new ObjectId(),
      seq: 5,
      ts: new Date(),
      type: "console",
      payload: { level: "error", text: "чужой прогон" },
    },
  );

  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(ctx.browserDigest?.consoleErrors.length, 1);
  assert.equal(
    ctx.browserDigest?.consoleErrors[0]?.text,
    "TypeError: cannot read x",
  );
  assert.equal(ctx.browserDigest?.networkFailures.length, 2);
  assert.deepEqual(
    ctx.browserDigest?.networkFailures.map((n) => n.url),
    ["https://api.example.com/chat", "https://api.example.com/x"],
  );
  assert.equal(ctx.browserDigest?.networkFailures[0]?.status, 500);
  assert.equal(
    ctx.browserDigest?.networkFailures[1]?.errorText,
    "net::ERR_CONNECTION_REFUSED",
  );
});

test("buildDiagnoseContext: дайджест капируется (≤30 каждый вид)", async () => {
  const { store, runEvents } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  const run = makeRun({ seq: 7, perTest: [failingTest] });
  for (let i = 0; i < 40; i++) {
    runEvents.docs.push(
      {
        _id: new ObjectId(),
        seq: 7,
        ts: new Date(),
        type: "console",
        payload: { level: "error", text: `ошибка ${i}` },
      },
      {
        _id: new ObjectId(),
        seq: 7,
        ts: new Date(),
        type: "network",
        payload: { method: "GET", url: `https://x.test/${i}`, status: 500 },
      },
    );
  }
  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.equal(ctx.browserDigest?.consoleErrors.length, 30);
  assert.equal(ctx.browserDigest?.networkFailures.length, 30);
});

test("buildDiagnoseContext: нет browser-событий (старый прогон без наблюдаемости) → пустые массивы дайджеста", async () => {
  const { store } = makeStore();
  const failingTest: RunTestResult = {
    title: "Тест A",
    project: "web-guest",
    status: "failed",
    durationMs: 20,
    error: "boom",
  };
  const run = makeRun({ seq: 1, perTest: [failingTest] });
  const ctx = await buildDiagnoseContext(store, run, failingTest);
  assert.deepEqual(ctx.browserDigest, {
    consoleErrors: [],
    networkFailures: [],
  });
});

// ── runAutoDiagnose: авто-триггер по завершению прогона ────────────────────

function failingRun(seq: number): RunDoc {
  return makeRun({
    seq,
    status: "failed",
    perTest: [
      {
        title: "Тест A",
        project: "web-guest",
        status: "failed",
        durationMs: 100,
        error: "boom",
      },
      {
        title: "Тест B",
        project: "web-guest",
        status: "passed",
        durationMs: 50,
      },
    ],
  });
}

test("runAutoDiagnose: failed-прогон пишет кэш диагноза для КАЖДОГО упавшего теста", async () => {
  const { store, aiDiagnoses } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({
      cause: "c",
      failedStep: "",
      suggestion: "s",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);

  await runAutoDiagnose({ store, llm }, failingRun(10));

  assert.equal(
    aiDiagnoses.docs.length,
    1,
    "продиагностирован только упавший тест",
  );
  const doc = aiDiagnoses.docs[0]!;
  assert.equal(doc.runSeq, 10);
  assert.equal(doc.testId, "Тест A::web-guest");
  assert.equal(doc.confidence, "low");
  assert.equal(doc.likelyKnownIssue, false);
  assert.equal(typeof doc.diagnosis, "string");
});

test("runAutoDiagnose: passed-прогон НЕ пишет кэш и не зовёт LLM вовсе", async () => {
  const { store, aiDiagnoses } = makeStore();
  const llm = fakeLlm(["не должно быть вызвано"]);
  const run = makeRun({
    seq: 11,
    status: "passed",
    perTest: [
      {
        title: "Тест A",
        project: "web-guest",
        status: "passed",
        durationMs: 10,
      },
    ],
  });

  await runAutoDiagnose({ store, llm }, run);

  assert.equal(aiDiagnoses.docs.length, 0);
  assert.equal(llm.calls.length, 0);
});

test("runAutoDiagnose: LLM не сконфигурирован (undefined) → тихо пропускает, не бросает", async () => {
  const { store, aiDiagnoses } = makeStore();
  await assert.doesNotReject(() => runAutoDiagnose({ store }, failingRun(12)));
  assert.equal(aiDiagnoses.docs.length, 0);
});

test("runAutoDiagnose: идемпотентность — повторный вызов на том же прогоне не дублирует и не зовёт LLM снова", async () => {
  const { store, aiDiagnoses } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({
      cause: "c",
      failedStep: "",
      suggestion: "s",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);
  const run = failingRun(13);

  await runAutoDiagnose({ store, llm }, run);
  await runAutoDiagnose({ store, llm }, run); // повтор — как если бы сработал дважды

  assert.equal(aiDiagnoses.docs.length, 1);
  assert.equal(llm.calls.length, 1, "второй вызов не должен снова дёргать LLM");
});

test("runAutoDiagnose: диагноз ОДНОГО теста упал (LlmError) — остальные тесты не страдают", async () => {
  const { store, aiDiagnoses } = makeStore();
  let call = 0;
  const llm: LlmClient = {
    async complete(): Promise<string> {
      call++;
      // Падает РОВНО на первом вызове (диагноз «Тест A») — «Тест C» диагностируется
      // штатно вторым вызовом (своя, отдельная попытка attempt=0).
      if (call === 1) throw new Error("сеть недоступна");
      return JSON.stringify({
        cause: "c",
        failedStep: "",
        suggestion: "s",
        confidence: "low",
        likelyKnownIssue: false,
      });
    },
    modelName(): string {
      return "fake-model";
    },
  };
  const run = makeRun({
    seq: 14,
    status: "failed",
    perTest: [
      {
        title: "Тест A",
        project: "web-guest",
        status: "failed",
        durationMs: 10,
        error: "e1",
      },
      {
        title: "Тест C",
        project: "web-guest",
        status: "timedOut",
        durationMs: 10,
        error: "e2",
      },
    ],
  });

  await assert.doesNotReject(() => runAutoDiagnose({ store, llm }, run));
  // Тест A упал на сетевой ошибке и не записался вовсе (лог warn, не бросили);
  // Тест C успел получить структурный диагноз вторым вызовом llm.complete.
  assert.equal(aiDiagnoses.docs.length, 1);
  assert.equal(aiDiagnoses.docs[0]?.testId, "Тест C::web-guest");
});

// ── HTTP-контракт POST /ai/diagnose (кэш / ?force / 503) ───────────────────

async function startApi(
  store: Store,
  llm?: LlmClient,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath: "/nonexistent/catalog.json",
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live: new LiveHub(),
      ...(llm ? { llm } : {}),
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function postJson(
  url: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

/**
 * FakeCollection, чей ПЕРВЫЙ `insertOne` бросает duplicate key (код 11000) —
 * симулирует гонку ручного `POST /ai/diagnose` с параллельным диагнозом того
 * же `(runSeq,testId)` (авто-триггер или другой ручной запрос, см. код-ревью
 * FIX8). «Победитель» гонки кладётся в `docs` НАПРЯМУЮ (как будто уже вставлен
 * конкурентом) до броска ошибки — детерминированная модель, без завязки на
 * тайминг (по образцу `ConflictingFirstInsertCollection` в projects.test.ts).
 */
class DuplicateKeyOnceCollection extends FakeCollection {
  private triggered = false;
  constructor(private readonly winnerDoc: Doc) {
    super();
  }
  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    if (!this.triggered) {
      this.triggered = true;
      this.docs.push({ ...this.winnerDoc, _id: new ObjectId() });
      throw Object.assign(
        new Error(
          "E11000 duplicate key error collection: qa_db.ai_diagnoses index: runSeq_1_testId_1 dup key",
        ),
        { code: 11000 },
      );
    }
    return super.insertOne(doc);
  }
}

/** Store с одним failed-прогоном (seq=20, тест "Тест A::web-guest"). */
function makeHttpStore(): {
  store: Store;
  aiDiagnoses: FakeCollection;
} {
  const runs = new FakeCollection();
  runs.docs.push({
    _id: new ObjectId(),
    ...makeRun({
      seq: 20,
      perTest: [
        {
          title: "Тест A",
          project: "web-guest",
          status: "failed",
          durationMs: 10,
          error: "boom",
        },
      ],
    }),
  });
  const aiDiagnoses = new FakeCollection();
  const store = {
    runs,
    aiDiagnoses,
    runEvents: new FakeCollection(),
    knownIssues: new FakeCollection(),
  } as unknown as Store;
  return { store, aiDiagnoses };
}

test("POST /ai/diagnose: LLM не сконфигурирован → 503", async () => {
  const { store } = makeHttpStore();
  const api = await startApi(store);
  try {
    const res = await postJson(`${api.url}/api/v1/qa/ai/diagnose`, {
      runSeq: 20,
      testId: "Тест A::web-guest",
    });
    assert.equal(res.status, 503);
  } finally {
    await api.close();
  }
});

test("POST /ai/diagnose: без кэша → зовёт LLM, пишет структурные поля, cached:false", async () => {
  const { store, aiDiagnoses } = makeHttpStore();
  const llm = fakeLlm([
    JSON.stringify({
      cause: "элемент не найден",
      failedStep: "click",
      suggestion: "проверить селектор",
      confidence: "medium",
      likelyKnownIssue: false,
    }),
  ]);
  const api = await startApi(store, llm);
  try {
    const res = await postJson(`${api.url}/api/v1/qa/ai/diagnose`, {
      runSeq: 20,
      testId: "Тест A::web-guest",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.cached, false);
    assert.equal(res.json.cause, "элемент не найден");
    assert.equal(res.json.confidence, "medium");
    assert.equal(aiDiagnoses.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("POST /ai/diagnose: повторный запрос БЕЗ force → отдаёт кэш, LLM не зовёт", async () => {
  const { store, aiDiagnoses } = makeHttpStore();
  aiDiagnoses.docs.push({
    _id: new ObjectId(),
    runSeq: 20,
    testId: "Тест A::web-guest",
    diagnosis: "старый текстовый диагноз (v1, без структурных полей)",
    model: "old-model",
    createdAt: new Date(),
  });
  const llm = fakeLlm(["не должно быть вызвано"]);
  const api = await startApi(store, llm);
  try {
    const res = await postJson(`${api.url}/api/v1/qa/ai/diagnose`, {
      runSeq: 20,
      testId: "Тест A::web-guest",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.cached, true);
    assert.equal(
      res.json.diagnosis,
      "старый текстовый диагноз (v1, без структурных полей)",
    );
    assert.equal(llm.calls.length, 0);
    assert.equal(aiDiagnoses.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("POST /ai/diagnose?force=1: перезаписывает кэш (не дублирует документ)", async () => {
  const { store, aiDiagnoses } = makeHttpStore();
  aiDiagnoses.docs.push({
    _id: new ObjectId(),
    runSeq: 20,
    testId: "Тест A::web-guest",
    diagnosis: "устаревший диагноз",
    model: "old-model",
    createdAt: new Date(),
  });
  const llm = fakeLlm([
    JSON.stringify({
      cause: "новая причина после ретеста",
      failedStep: "",
      suggestion: "перепроверить фикстуру",
      confidence: "high",
      likelyKnownIssue: true,
    }),
  ]);
  const api = await startApi(store, llm);
  try {
    const res = await postJson(`${api.url}/api/v1/qa/ai/diagnose?force=1`, {
      runSeq: 20,
      testId: "Тест A::web-guest",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.cached, false);
    assert.equal(res.json.cause, "новая причина после ретеста");
    assert.equal(llm.calls.length, 1, "force всё же зовёт LLM ровно один раз");
    assert.equal(
      aiDiagnoses.docs.length,
      1,
      "документ перезаписан, не задублирован",
    );
    assert.equal(
      String(aiDiagnoses.docs[0]?.diagnosis).includes("новая причина"),
      true,
    );
  } finally {
    await api.close();
  }
});

test("POST /ai/diagnose (без force): гонка на insertOne (E11000) → НЕ 500, отдаёт диагноз конкурента, cached:true, без дубля", async () => {
  const runs = new FakeCollection();
  runs.docs.push({
    _id: new ObjectId(),
    ...makeRun({
      seq: 30,
      perTest: [
        {
          title: "Тест A",
          project: "web-guest",
          status: "failed",
          durationMs: 10,
          error: "boom",
        },
      ],
    }),
  });
  const winnerDoc: Doc = {
    runSeq: 30,
    testId: "Тест A::web-guest",
    diagnosis: "диагноз конкурента (успел раньше)",
    model: "fake-model",
    createdAt: new Date(),
    cause: "гонка авто-триггера",
    confidence: "medium",
  };
  const aiDiagnoses = new DuplicateKeyOnceCollection(winnerDoc);
  const store = {
    runs,
    aiDiagnoses,
    runEvents: new FakeCollection(),
    knownIssues: new FakeCollection(),
  } as unknown as Store;
  const llm = fakeLlm([
    JSON.stringify({
      cause: "наша причина (проиграла гонку)",
      failedStep: "",
      suggestion: "s",
      confidence: "low",
      likelyKnownIssue: false,
    }),
  ]);
  const api = await startApi(store, llm);
  try {
    const res = await postJson(`${api.url}/api/v1/qa/ai/diagnose`, {
      runSeq: 30,
      testId: "Тест A::web-guest",
    });
    assert.equal(res.status, 200); // раньше падало 500 на E11000
    assert.equal(res.json.cached, true);
    assert.equal(res.json.cause, "гонка авто-триггера");
    assert.equal(aiDiagnoses.docs.length, 1, "не задублировали документ");
  } finally {
    await api.close();
  }
});

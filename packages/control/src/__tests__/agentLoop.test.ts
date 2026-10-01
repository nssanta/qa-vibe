/**
 * Юнит-тесты ручного tool-loop ИИ-агента сборки сценариев (`llm/agentLoop.ts`):
 * полный успешный проход (web_fetch → inspect → dry_run → done) со СТАБ-LLM,
 * отказ dry_run на невалидных шагах (прогон не стартует), анти-зацикливание,
 * лимит итераций, ретрай на невалидный JSON-ответ.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { RunDoc } from "../store/types.js";
import type { TestAssetDoc } from "../store/types.js";
import type { Store } from "../store/mongo.js";
import type { TestAssetGenerator } from "../testAssets/generator.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import type { WebFetchClient, WebFetchResult } from "../llm/webFetch.js";
import type {
  AgentBrowserEvidence,
  AgentBrowserSession,
} from "../llm/agentBrowserSession.js";
import {
  runAgentSession,
  type AgentEvent,
  type AgentLoopDeps,
  type AgentSessionInput,
} from "../llm/agentLoop.js";
import { FakeCollection } from "./fakeMongo.js";

/** Fake LLM: отдаёт заранее заданные ответы по очереди (в порядке вызовов). */
function fakeLlm(replies: string[]): LlmClient & { calls: LlmCompleteOpts[] } {
  const calls: LlmCompleteOpts[] = [];
  let i = 0;
  return {
    calls,
    async complete(opts: LlmCompleteOpts): Promise<string> {
      calls.push(opts);
      if (i >= replies.length) {
        throw new Error(
          `fakeLlm: запрошен ответ #${i}, но их только ${replies.length}`,
        );
      }
      return replies[i++]!;
    },
    modelName(): string {
      return "fake-model";
    },
  };
}

/** Fake web_fetch: всегда сконфигурирован, отдаёт заданный markdown. */
function fakeWebFetch(
  result: WebFetchResult = {
    markdown: '# Orders\n<input placeholder="Search orders">',
  },
): WebFetchClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    isConfigured: () => true,
    async fetchPage(url: string): Promise<WebFetchResult> {
      calls.push(url);
      return result;
    },
  };
}

/** Стор поверх in-memory коллекций (customScenarios/runs/runEvents). */
function makeStore(): {
  store: Store;
  customScenarios: FakeCollection;
  runs: FakeCollection;
  runEvents: FakeCollection;
} {
  const customScenarios = new FakeCollection();
  const runs = new FakeCollection();
  const runEvents = new FakeCollection();
  const store = { customScenarios, runs, runEvents } as unknown as Store;
  return { store, customScenarios, runs, runEvents };
}

/**
 * Fake-раннер: enqueue сразу пишет RunDoc в store.runs готовым терминальным
 * статусом (status по умолчанию "passed") — dry_run не ждёт реальный поллинг
 * в тестах.
 */
function makeFakeRunner(
  runs: FakeCollection,
  opts: {
    status?: RunDoc["status"];
    perTest?: RunDoc["perTest"];
    errorMessage?: string;
  } = {},
): {
  enqueue(input: {
    env: string;
    scenarios: string[];
    trigger: { type: "api"; actor?: string };
  }): Promise<RunDoc>;
} {
  let seq = 0;
  return {
    async enqueue(input): Promise<RunDoc> {
      seq += 1;
      const doc: RunDoc = {
        seq,
        suite: "",
        env: input.env,
        scenarios: input.scenarios,
        platforms: "",
        trigger: input.trigger,
        status: opts.status ?? "passed",
        createdAt: new Date(),
        perTest: opts.perTest ?? [],
        ...(opts.errorMessage ? { errorMessage: opts.errorMessage } : {}),
      };
      await runs.insertOne(doc as unknown as Record<string, unknown>);
      return doc;
    },
  };
}

function collectEvents(): {
  events: AgentEvent[];
  onEvent: (e: AgentEvent) => void;
} {
  const events: AgentEvent[] = [];
  return { events, onEvent: (e) => void events.push(e) };
}

const VALID_STEPS = [
  { type: "open_page", path: "/chat" },
  { type: "fill", name: "Search", selector: "#search", value: "orders" },
  { type: "element_visible", name: "Completion", text: "Done" },
];

// ── (a) Полный успешный проход: web_fetch → inspect → dry_run → done ───────

test("runAgentSession: полный проход исполняет тулы, валидирует шаги, эмитит события, возвращает done", async () => {
  const { store, customScenarios, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const llm = fakeLlm([
    JSON.stringify({
      thought: "сначала посмотрю на страницу",
      tool: "web_fetch",
      args: { url: "https://target.example/chat" },
    }),
    JSON.stringify({
      thought: "проверю белый список шагов",
      tool: "inspect",
      args: { kind: "steps" },
    }),
    JSON.stringify({
      thought: "прогоню черновик",
      tool: "dry_run",
      args: { steps: VALID_STEPS },
    }),
    JSON.stringify({
      thought: "всё прошло, финал",
      done: { steps: VALID_STEPS, summary: "Проверка ответа бота на 2+2" },
    }),
  ]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
    dryRunPollMs: 5,
  };
  const result = await runAgentSession(
    deps,
    { description: "проверить ответ бота на 2+2" },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.equal(result.steps?.length, 3);
  assert.equal(result.summary, "Проверка ответа бота на 2+2");

  // Тулы реально исполнились: web_fetch дошёл до fake-клиента, dry_run создал
  // custom-сценарий и поставил прогон в очередь.
  assert.deepEqual(webFetch.calls, ["https://target.example/chat"]);
  assert.equal(customScenarios.docs.length, 1);
  assert.match(String(customScenarios.docs[0]?.id), /^custom\.ai-agent-/);
  assert.equal(runs.docs.length, 1);

  // События покрывают весь ход: thought → tool_call/tool_result по каждому
  // тулу → done.
  const types = events.map((e) => e.type);
  assert.deepEqual(types, [
    "thought",
    "tool_call",
    "tool_result",
    "thought",
    "tool_call",
    "tool_result",
    "thought",
    "tool_call",
    "tool_result",
    "thought",
    "done",
  ]);
  const toolCalls = events.filter((e) => e.type === "tool_call") as Extract<
    AgentEvent,
    { type: "tool_call" }
  >[];
  assert.deepEqual(
    toolCalls.map((e) => e.tool),
    ["web_fetch", "inspect", "dry_run"],
  );
  const doneEvent = events.find((e) => e.type === "done") as Extract<
    AgentEvent,
    { type: "done" }
  >;
  assert.equal(doneEvent.steps.length, 3);
});

test("runAgentSession: browser_inspect получает выбранную QA-сессию и только после dry_run принимает done", async () => {
  const { store, runs } = makeStore();
  const seen: unknown[] = [];
  const llm = fakeLlm([
    JSON.stringify({
      tool: "browser_inspect",
      args: { url: "https://target.example/chat" },
    }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({
      done: { steps: VALID_STEPS, summary: "проверено браузером" },
    }),
  ]);
  const runner = {
    ...makeFakeRunner(runs),
    async inspectPage(input: unknown): Promise<unknown> {
      seen.push(input);
      return {
        url: "https://target.example/chat",
        title: "Chat",
        elements: [],
      };
    },
  };
  const { onEvent } = collectEvents();
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner,
      dryRunPollMs: 5,
    },
    {
      description: "проверить чат",
      env: "dev",
      accountId: "qa@example.test",
      accountRole: "user",
    },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.deepEqual(seen, [
    {
      url: "https://target.example/chat",
      env: "dev",
      accountId: "qa@example.test",
      accountRole: "user",
    },
  ]);
});

// ── (b) dry_run с невалидными шагами → zod-ошибка модели, прогон НЕ стартует ─

test("agent matrix requests fail before model calls or dry-run writes", async () => {
  const { store, customScenarios, runs } = makeStore();
  const llm = fakeLlm([]);
  await assert.rejects(
    runAgentSession(
      {
        llm,
        webFetch: fakeWebFetch(),
        store,
        catalogPath: "/nonexistent/catalog.json",
        runner: makeFakeRunner(runs),
      },
      { description: "Check the page", platforms: "firefox,webkit" },
      () => {},
    ),
    /platforms matrix.*browser profile.*separate runs/,
  );
  assert.equal(llm.calls.length, 0);
  assert.equal(customScenarios.docs.length, 0);
  assert.equal(runs.docs.length, 0);
});

test("dry_run rejects an unexecuted matrix before creating a draft or run", async () => {
  const { store, customScenarios, runs } = makeStore();
  const { events, onEvent } = collectEvents();
  const result = await runAgentSession(
    {
      llm: fakeLlm([
        JSON.stringify({
          tool: "dry_run",
          args: { steps: VALID_STEPS, platforms: "firefox" },
        }),
      ]),
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      maxIterations: 1,
    },
    { description: "Check the page" },
    onEvent,
  );
  assert.notEqual(result.stopReason, "done");
  assert.equal(customScenarios.docs.length, 0);
  assert.equal(runs.docs.length, 0);
  const rejection = events.find(
    (event) => event.type === "tool_result" && event.tool === "dry_run",
  ) as Extract<AgentEvent, { type: "tool_result" }>;
  assert.match(
    rejection.result,
    /platforms matrix.*browser profile.*separate runs/,
  );
});

test("runAgentSession: невалидный dry_run не стартует; исправленный запускается один раз", async () => {
  const { store, customScenarios, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const llm = fakeLlm([
    JSON.stringify({
      tool: "dry_run",
      args: { steps: [{ type: "not_a_real_step" }] },
    }),
    JSON.stringify({
      tool: "dry_run",
      args: { steps: VALID_STEPS },
    }),
    JSON.stringify({ done: { steps: VALID_STEPS, summary: "ок, поправил" } }),
  ]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  // Невалидная первая попытка отклонена ДО записи; единственные документы
  // относятся к следующему исправленному dry_run.
  assert.equal(customScenarios.docs.length, 1);
  assert.equal(runs.docs.length, 1);
  assert.equal(result.stopReason, "done");

  const toolResult = events.find(
    (event) =>
      event.type === "tool_result" && event.result.includes("невалидны"),
  ) as Extract<AgentEvent, { type: "tool_result" }>;
  assert.match(toolResult.result, /невалидны/);
  assert.match(toolResult.result, /НЕ запущен/);
});

test("runAgentSession: browser dry_run не запускает текст, которого нет в свежем snapshot", async () => {
  const { store, customScenarios, runs } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({ tool: "snapshot", args: {} }),
    JSON.stringify({
      tool: "dry_run",
      args: {
        steps: [
          { type: "open_page", path: "/" },
          { type: "element_visible", name: "ложный ориентир", text: "DEBUG" },
        ],
      },
    }),
  ]);
  const browserSession: AgentBrowserSession = {
    async execute() {
      return { status: "ok", evidence: BROWSER_EVIDENCE };
    },
    evidence: () => [BROWSER_EVIDENCE],
    close: async () => {},
  };
  const { events, onEvent } = collectEvents();
  await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      browserSession,
      maxIterations: 2,
      dryRunPollMs: 5,
    },
    { description: "проверь загрузку" },
    onEvent,
  );

  assert.equal(customScenarios.docs.length, 0);
  assert.equal(runs.docs.length, 0);
  const rejected = events.find(
    (event) =>
      event.type === "tool_result" &&
      event.result.includes("не найден в последнем snapshot"),
  );
  assert.equal(rejected?.type, "tool_result");
  if (rejected?.type === "tool_result") {
    assert.match(rejected.result, /Прогон НЕ запущен/);
  }
});

test("runAgentSession: done с изменёнными steps требует новый успешный dry_run", async () => {
  const { store, runs } = makeStore();
  const changedSteps = VALID_STEPS.slice(0, 2);
  const llm = fakeLlm([
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({ done: { steps: changedSteps, summary: "слишком рано" } }),
    JSON.stringify({ tool: "dry_run", args: { steps: changedSteps } }),
    JSON.stringify({ done: { steps: changedSteps, summary: "проверено" } }),
  ]);
  const { events, onEvent } = collectEvents();
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      dryRunPollMs: 5,
    },
    { description: "проверить совпадение шагов" },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.deepEqual(result.steps, changedSteps);
  assert.ok(
    events.some(
      (event) =>
        event.type === "retry" && event.reason.includes("точно совпадать"),
    ),
  );
});

// ── (c) Анти-зацикливание: третий идентичный tool+args → stopReason "loop" ─

test("runAgentSession: третий идентичный tool+args подряд → stopReason loop", async () => {
  const { store, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const repeated = JSON.stringify({ tool: "inspect", args: { kind: "steps" } });
  const llm = fakeLlm([repeated, repeated, repeated]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  assert.equal(result.stopReason, "loop");
  // Повторный inspect допустим после изменения страницы; третий подряд — цикл.
  assert.equal(llm.calls.length, 3);
  const stopped = events.find((e) => e.type === "stopped") as Extract<
    AgentEvent,
    { type: "stopped" }
  >;
  assert.equal(stopped.reason, "loop");
});

// ── (d) Лимит итераций ──────────────────────────────────────────────────────

test("runAgentSession: достижение лимита итераций → stopReason max_iterations", async () => {
  const { store, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const llm = fakeLlm([
    JSON.stringify({ tool: "inspect", args: { kind: "steps" } }),
    JSON.stringify({ tool: "inspect", args: { kind: "selectors" } }),
  ]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
    maxIterations: 2,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  assert.equal(result.stopReason, "max_iterations");
  assert.equal(llm.calls.length, 2);
  const stopped = events.find((e) => e.type === "stopped") as Extract<
    AgentEvent,
    { type: "stopped" }
  >;
  assert.match(stopped.detail ?? "", /лимит итераций/);
});

// ── Ретрай на невалидный JSON-ответ (как draft.ts) ──────────────────────────

test("runAgentSession: невалидный JSON на ходу → один ретрай, затем успешный done", async () => {
  const { store, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const llm = fakeLlm([
    "это не JSON вообще",
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({ done: { steps: VALID_STEPS, summary: "восстановились" } }),
  ]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.equal(llm.calls.length, 3);
  assert.ok(events.some((e) => e.type === "retry"));
});

test("runAgentSession: невалидный JSON дважды подряд → stopReason invalid_response", async () => {
  const { store, runs } = makeStore();
  const webFetch = fakeWebFetch();
  const llm = fakeLlm(["мусор", "снова мусор"]);
  const runner = makeFakeRunner(runs);
  const { onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  assert.equal(result.stopReason, "invalid_response");
  assert.equal(llm.calls.length, 2);
  assert.match(
    llm.calls[0]?.instructions ?? "",
    /element_visible[\s\S]*НИКОГДА не передавай как tool верхнего уровня/,
  );
  assert.doesNotMatch(llm.calls[0]?.instructions ?? "", /DEBUG/);
  assert.match(
    llm.calls[0]?.instructions ?? "",
    /подставляй только точный видимый текст\/состояние из свежего snapshot/,
  );
  assert.match(
    llm.calls[1]?.messages.at(-1)?.content ?? "",
    /Тип шага сценария передавай только внутри dry_run\.args\.steps или done\.steps/,
  );
});

// ── web_fetch недоступен ────────────────────────────────────────────────────

test("runAgentSession: web_fetch не сконфигурирован → тексту модели понятное сообщение, сессия продолжается", async () => {
  const { store, runs } = makeStore();
  const webFetch: WebFetchClient = {
    isConfigured: () => false,
    fetchPage: async () => ({ error: "не должен вызываться" }),
  };
  const llm = fakeLlm([
    JSON.stringify({ tool: "web_fetch", args: { url: "https://x" } }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({
      done: { steps: VALID_STEPS, summary: "ладно, без web_fetch" },
    }),
  ]);
  const runner = makeFakeRunner(runs);
  const { events, onEvent } = collectEvents();

  const deps: AgentLoopDeps = {
    llm,
    webFetch,
    store,
    catalogPath: "/nonexistent/catalog.json",
    runner,
  };
  const result = await runAgentSession(
    deps,
    { description: "что-нибудь" },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  const toolResult = events.find((e) => e.type === "tool_result") as Extract<
    AgentEvent,
    { type: "tool_result" }
  >;
  assert.match(toolResult.result, /недоступен/);
});

const BROWSER_EVIDENCE: AgentBrowserEvidence = {
  id: "evidence-1",
  ts: new Date(0).toISOString(),
  action: "click",
  url: "https://target.example/",
  title: "Target",
  text: "Done",
  elements: [],
  consoleErrors: [],
  networkFailures: [],
  screenshotId: "shot-1",
  screenshotSha256: "abc",
};

test("runAgentSession v2: risky action ждёт approval, сохраняет evidence и подтверждает fresh replay", async () => {
  const { store, runs } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({
      tool: "click",
      args: { selector: "#delete" },
    }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({
      done: { steps: VALID_STEPS, summary: "проверено после replay" },
    }),
  ]);
  let browserCalls = 0;
  const browserSession: AgentBrowserSession = {
    async execute(_action, _args, opts) {
      browserCalls += 1;
      if (!opts?.approvalId) {
        return {
          status: "approval_required",
          request: {
            requestId: "approval-1",
            action: "click",
            risk: "destructive",
            summary: "delete",
            args: { selector: "#delete" },
          },
        };
      }
      return { status: "ok", evidence: BROWSER_EVIDENCE };
    },
    evidence: () => [BROWSER_EVIDENCE],
    close: async () => {},
  };
  const { events, onEvent } = collectEvents();
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      browserSession,
      requestHuman: async (request) => {
        assert.equal(request.kind, "approval");
        return { approved: true };
      },
      dryRunPollMs: 5,
    },
    {
      sessionId: "v2-session",
      description: "проверить удаление",
    },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.equal(browserCalls, 2);
  assert.deepEqual(result.evidence, [BROWSER_EVIDENCE]);
  assert.ok(events.some((event) => event.type === "approval_required"));
  assert.ok(
    events.some(
      (event) => event.type === "resumed" && event.response === "approved",
    ),
  );
  assert.ok(events.some((event) => event.type === "evidence"));
  assert.ok(events.some((event) => event.type === "replay_started"));
  assert.ok(
    events.some((event) => event.type === "replay_result" && event.passed),
  );
});

test("runAgentSession v2: maxIterations ставит loop на pause/ask и продолжает после message", async () => {
  const { store, runs } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({ tool: "inspect", args: { kind: "steps" } }),
    JSON.stringify({ tool: "inspect", args: { kind: "selectors" } }),
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    JSON.stringify({ done: { steps: VALID_STEPS, summary: "готово" } }),
  ]);
  const { events, onEvent } = collectEvents();
  let prompts = 0;
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      maxIterations: 2,
      requestHuman: async (request) => {
        assert.equal(request.kind, "message");
        prompts += 1;
        return { message: "Продолжи и проверь текущий черновик" };
      },
      dryRunPollMs: 5,
    },
    { description: "сложная задача" },
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.equal(prompts, 1);
  assert.ok(events.some((event) => event.type === "needs_input"));
  assert.ok(
    events.some(
      (event) => event.type === "resumed" && event.response === "message",
    ),
  );
});

test("runAgentSession v2: failure возвращает последний валидный partial draft", async () => {
  const { store, runs } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({ tool: "dry_run", args: { steps: VALID_STEPS } }),
    "invalid",
    "still invalid",
  ]);
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs, {
        status: "failed",
        errorMessage: "expected failure",
      }),
      dryRunPollMs: 5,
    },
    { description: "верни partial" },
    () => {},
  );

  assert.equal(result.stopReason, "invalid_response");
  assert.deepEqual(result.partialSteps, VALID_STEPS);
});

test("runAgentSession: fixtureMode=ask показывает безопасный lifecycle и не пишет код в tool_call", async () => {
  const { store, runs } = makeStore();
  const created: TestAssetDoc = {
    id: "asset.generated-avatar",
    projectId: "project-fixture",
    fileName: "avatar.png",
    mimeType: "image/png",
    bytes: 123,
    sha256: "sha",
    storageKey: "private/path.bin",
    source: "generated",
    lifecycle: "temporary",
    expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    archived: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const generator: TestAssetGenerator = {
    async generate(input) {
      assert.match(input.code, /ctx\.write/);
      return created;
    },
  };
  const fixtureSteps = [
    { type: "open_page", path: "/" },
    { type: "element_visible", name: "заголовок", text: "Страница" },
  ];
  const llm = fakeLlm([
    JSON.stringify({
      tool: "generate_fixture",
      args: {
        fileName: "avatar.png",
        mimeType: "image/png",
        purpose: "проверить загрузку аватара",
        code: "export default async function(ctx){ await ctx.write({name:'avatar.png',mimeType:'image/png',data:'x'}) }",
      },
    }),
    JSON.stringify({ tool: "dry_run", args: { steps: fixtureSteps } }),
    JSON.stringify({ done: { steps: fixtureSteps, summary: "готово" } }),
  ]);
  const { events, onEvent } = collectEvents();
  const input: AgentSessionInput = {
    description: "загрузить новый аватар",
    fixtureMode: "ask" as const,
    executionContext: {
      projectId: "project-fixture",
      targetId: "target",
      target: {
        id: "target",
        name: "Target",
        env: "qa",
        webUrl: "https://target.example",
        riskClass: "safe" as const,
      },
      packRefs: [{ id: "generic-web", version: "1" }],
      safetyMode: "safe" as const,
    },
  };
  const result = await runAgentSession(
    {
      llm,
      webFetch: fakeWebFetch(),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: makeFakeRunner(runs),
      fixtureGenerator: generator,
      requestHuman: async (request) => {
        assert.equal(request.kind, "approval");
        assert.equal(request.request.action, "generate_fixture");
        assert.doesNotMatch(JSON.stringify(request.request), /ctx\.write/);
        return { approved: true };
      },
      dryRunPollMs: 5,
    },
    input,
    onEvent,
  );

  assert.equal(result.stopReason, "done");
  assert.deepEqual(input.assetIds, [created.id]);
  const requested = events.find((event) => event.type === "fixture_requested");
  assert.equal(requested?.type, "fixture_requested");
  if (requested?.type === "fixture_requested") {
    assert.equal(requested.fixture.fileName, "avatar.png");
    assert.equal(requested.fixture.purpose, "проверить загрузку аватара");
  }
  const generated = events.find((event) => event.type === "fixture_generated");
  assert.equal(generated?.type, "fixture_generated");
  if (generated?.type === "fixture_generated") {
    assert.equal(generated.asset.id, created.id);
    assert.equal(generated.asset.expiresAt, "2030-01-01T00:00:00.000Z");
  }
  const call = events.find((event) => event.type === "tool_call");
  assert.equal(call?.type, "tool_call");
  if (call?.type === "tool_call") {
    assert.doesNotMatch(JSON.stringify(call.args), /ctx\.write/);
  }
});

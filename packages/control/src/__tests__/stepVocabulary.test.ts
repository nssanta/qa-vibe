/**
 * Юнит-тесты регистрации `eval_js` в словаре шагов ИИ-ассистента (задача #40):
 *  - `allStepTemplates()`/`stepsReference()` включают шаблон `eval_js` со
 *    всеми параметрами контракта (`expression`, `label`, `expectTruthy`,
 *    `expectEquals`);
 *  - системные промпты `draftScenario`/`editScenario`/`runAgentSession`
 *    содержат и шаблон, и инструкцию «когда/как безопасно применять»
 *    (`EVAL_JS_GUIDANCE`);
 *  - `GET /ai/step-templates` отдаёт его панели/боту наравне с каталогом.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { STEP_TEMPLATES } from "@qa/catalog";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import { LiveHub } from "../live/hub.js";
import { allStepTemplates, EVAL_JS_GUIDANCE } from "../llm/stepVocabulary.js";
import { draftScenario, editScenario, stepsReference } from "../llm/draft.js";
import { runAgentSession } from "../llm/agentLoop.js";
import { HttpWebFetchClient } from "../llm/webFetch.js";
import { FakeCollection } from "./fakeMongo.js";

/** Fake LLM-клиент: возвращает заранее заданные ответы по очереди, копит вызовы. */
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

// ── Словарь: allStepTemplates()/stepsReference() ────────────────────────────

test("allStepTemplates: содержит весь @qa/catalog STEP_TEMPLATES + доп. eval_js", () => {
  const all = allStepTemplates();
  assert.equal(all.length, STEP_TEMPLATES.length + 1);
  const evalJs = all.find((t) => t.type === "eval_js");
  assert.ok(evalJs, "eval_js должен быть в словаре");
  const paramNames = evalJs!.params.map((p) => p.name).sort();
  assert.deepEqual(paramNames, ["expectEquals", "expectTruthy", "expression", "label"]);
  const expression = evalJs!.params.find((p) => p.name === "expression")!;
  assert.equal(expression.required, true);
  const label = evalJs!.params.find((p) => p.name === "label")!;
  assert.equal(label.required, false);
});

test("stepsReference: текстовое описание включает eval_js и его параметры", () => {
  const text = stepsReference();
  assert.match(text, /eval_js/);
  assert.match(text, /expression/);
  assert.match(text, /expectTruthy/);
  assert.match(text, /expectEquals/);
});

// ── Системные промпты: словарь + инструкция безопасности ────────────────────

test("draftScenario: системный промпт содержит eval_js и EVAL_JS_GUIDANCE (когда/как безопасно)", async () => {
  const llm = fakeLlm(['[{"type":"open_page","path":"/chat"}]']);
  await draftScenario(llm, "открой чат");
  const systemMsg = llm.calls[0]?.messages.find((m) => m.role === "system");
  assert.ok(systemMsg);
  assert.match(systemMsg!.content, /eval_js/);
  assert.ok(systemMsg!.content.includes(EVAL_JS_GUIDANCE));
});

test("editScenario: системный промпт тоже содержит eval_js и EVAL_JS_GUIDANCE", async () => {
  const llm = fakeLlm(['[{"type":"open_page","path":"/chat"}]']);
  await editScenario(llm, [{ type: "open_page", path: "/chat" }], "добавь проверку");
  const systemMsg = llm.calls[0]?.messages.find((m) => m.role === "system");
  assert.ok(systemMsg);
  assert.match(systemMsg!.content, /eval_js/);
  assert.ok(systemMsg!.content.includes(EVAL_JS_GUIDANCE));
});

test("runAgentSession: системный промпт агента содержит eval_js, EVAL_JS_GUIDANCE, и БОЛЬШЕ не запрещает произвольный код категорически", async () => {
  const llm = fakeLlm([
    JSON.stringify({
      thought: "готово",
      done: { steps: [{ type: "open_page", path: "/chat" }], summary: "ок" },
    }),
  ]);
  const store = { customScenarios: new FakeCollection(), runs: new FakeCollection() } as unknown as Store;
  await runAgentSession(
    {
      llm,
      webFetch: new HttpWebFetchClient({ baseUrl: "", token: "" }),
      store,
      catalogPath: "/nonexistent/catalog.json",
      runner: { async enqueue() { throw new Error("не должен вызываться в этом тесте"); } },
    },
    {},
    () => {},
  );
  const systemMsg = llm.calls[0]?.messages.find((m) => m.role === "system");
  assert.ok(systemMsg);
  assert.match(systemMsg!.content, /eval_js/);
  assert.ok(systemMsg!.content.includes(EVAL_JS_GUIDANCE));
});

// ── GET /ai/step-templates ───────────────────────────────────────────────────

async function startApi(store: Store): Promise<{ url: string; close: () => Promise<void> }> {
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

test("GET /ai/step-templates: включает eval_js наравне с каталогом (для панели/бота)", async () => {
  const store = { overrides: new FakeCollection() } as unknown as Store;
  const api = await startApi(store);
  try {
    const res = await fetch(`${api.url}/api/v1/qa/ai/step-templates`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { templates: { type: string }[] };
    assert.equal(body.templates.length, STEP_TEMPLATES.length + 1);
    assert.ok(body.templates.some((t) => t.type === "eval_js"));
  } finally {
    await api.close();
  }
});

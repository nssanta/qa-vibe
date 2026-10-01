/** Юнит-тесты CRUD кастомных сценариев и ai/draft (с fake LLM). */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { LlmClient, LlmCompleteOpts } from "../llm/client.js";
import { editScenario } from "../llm/draft.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** Store поверх FakeCollection (customScenarios + прочие пустые). */
function makeStore(): { store: Store; customScenarios: FakeCollection } {
  const customScenarios = new FakeCollection();
  const store = {
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
    aiDiagnoses: new FakeCollection(),
  } as unknown as Store;
  return { store, customScenarios };
}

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

async function startApi(
  store: Store,
  llm?: LlmClient,
  catalogPath = "/nonexistent/catalog.json",
): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: {} as unknown as Runner,
      catalogPath,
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
  method = "POST",
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

test("POST /custom-scenarios: создаёт сценарий с id custom.* и version 1", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios`,
      {
        title: "Открыть чат",
        steps: [
          { type: "open_page", path: "/chat" },
          { type: "element_visible", name: "композер", selector: "textarea" },
        ],
      },
    );
    assert.equal(status, 201);
    const scenario = json.scenario as {
      id: string;
      version: number;
      archived: boolean;
    };
    assert.match(scenario.id, /^custom\./);
    assert.equal(scenario.version, 1);
    assert.equal(scenario.archived, false);
    assert.equal(customScenarios.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("POST /custom-scenarios: невалидные шаги → 400 с issues", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios`,
      { title: "Плохой", steps: [{ type: "eval", code: "x" }] },
    );
    assert.equal(status, 400);
    assert.ok(Array.isArray(json.issues));
  } finally {
    await api.close();
  }
});

test("PUT /custom-scenarios/:id: обновляет и бампит version", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "V1",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;
    const upd = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      { title: "V2", steps: [{ type: "wait", seconds: 1 }] },
      "PUT",
    );
    assert.equal(upd.status, 200);
    const scenario = upd.json.scenario as { title: string; version: number };
    assert.equal(scenario.title, "V2");
    assert.equal(scenario.version, 2);
  } finally {
    await api.close();
  }
});

test("DELETE /custom-scenarios/:id: архивирует (не удаляет физически)", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const created = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "Архив",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;
    const del = await postJson(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      {},
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(customScenarios.docs.length, 1);
    assert.equal(customScenarios.docs[0]?.archived, true);
  } finally {
    await api.close();
  }
});

test("GET /custom-scenarios: по умолчанию скрывает архивные", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const c = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "Скрыть",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (c.json.scenario as { id: string }).id;
    await postJson(`${api.url}/api/v1/qa/custom-scenarios/${id}`, {}, "DELETE");
    const res = await fetch(`${api.url}/api/v1/qa/custom-scenarios`);
    const json = (await res.json()) as { scenarios: unknown[] };
    assert.equal(json.scenarios.length, 0);
  } finally {
    await api.close();
  }
});

// ── Черновики ИИ-агента скрыты из листингов (код-ревью FIX2, MEDIUM) ────────

test("GET /custom-scenarios и GET /catalog: черновик ИИ-агента (custom.ai-agent-<sessionId>) исключён из ОБОИХ листингов, обычный custom.* виден", async () => {
  const { store, customScenarios } = makeStore();
  const dir = await mkdtemp(join(tmpdir(), "qa-catalog-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(catalogPath, JSON.stringify({ scenarios: [] }), "utf8");
  const api = await startApi(store, undefined, catalogPath);
  try {
    // Обычный кастомный сценарий — должен остаться видимым в обоих листингах.
    const created = await postJson(`${api.url}/api/v1/qa/custom-scenarios`, {
      title: "Обычный",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    assert.equal(created.status, 201);
    const normalId = (created.json.scenario as { id: string }).id;

    // Черновик ИИ-агента — кладём напрямую (в реальности его создаёт
    // agentLoop.ts runDryRun при тулле dry_run), с id custom.ai-agent-<sessionId>.
    const now = new Date();
    await customScenarios.insertOne({
      id: "custom.ai-agent-abc123",
      title: "ИИ-агент: черновик сценария (сессия abc123)",
      description:
        "Временный сценарий для dry_run ИИ-агента сборки автотестов.",
      steps: [{ type: "open_page", path: "/chat" }],
      suites: ["custom"],
      envPolicy: {},
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    // Сам документ остаётся в БД (нужен для dry-run внутри сессии агента) —
    // фикс скрывает его только из ВЫДАЧИ листингов, не из хранилища.
    assert.equal(customScenarios.docs.length, 2);

    const list = await fetch(`${api.url}/api/v1/qa/custom-scenarios`);
    const listJson = (await list.json()) as { scenarios: { id: string }[] };
    assert.equal(listJson.scenarios.length, 1);
    assert.equal(listJson.scenarios[0]?.id, normalId);
    assert.ok(
      !listJson.scenarios.some((s) => s.id.startsWith("custom.ai-agent-")),
    );

    const catalog = await fetch(`${api.url}/api/v1/qa/catalog`);
    const catalogJson = (await catalog.json()) as {
      scenarios: { id: string }[];
    };
    const catalogIds = catalogJson.scenarios.map((s) => s.id);
    assert.ok(catalogIds.includes(normalId));
    assert.ok(!catalogIds.some((id) => id.startsWith("custom.ai-agent-")));
  } finally {
    await api.close();
  }
});

// ── ai/draft ─────────────────────────────────────────────────────────────────

test("POST /ai/draft: fake LLM → валидные шаги", async () => {
  const { store } = makeStore();
  const llm = fakeLlm([
    JSON.stringify([
      { type: "open_page", path: "/chat" },
      { type: "fill", name: "Search", selector: "#search", value: "orders" },
      { type: "element_visible", name: "Order result", text: "Order found" },
    ]),
  ]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "открыть поиск заказов",
    });
    assert.equal(status, 200);
    const steps = json.steps as { type: string }[];
    assert.equal(steps.length, 3);
    assert.equal(steps[0]?.type, "open_page");
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: не-тестовое описание → 422 без ретрая", async () => {
  const { store } = makeStore();
  const llm = fakeLlm([
    JSON.stringify({ not_a_test: "это приветствие, а не сценарий" }),
  ]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "Привет.",
    });
    assert.equal(status, 422);
    assert.match(String(json.error), /не похоже на сценарий теста/);
    assert.equal(llm.calls.length, 1); // отказ распознан сразу, без ретрая
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: невалидный JSON — ретрай, затем 422", async () => {
  const { store } = makeStore();
  const llm = fakeLlm(["не json", "тоже не json"]);
  const api = await startApi(store, llm);
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "мусор",
    });
    assert.equal(status, 422);
    assert.equal(llm.calls.length, 2); // был ровно один ретрай
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: без LLM → 503", async () => {
  const { store } = makeStore();
  const api = await startApi(store); // llm не передан
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      description: "что-нибудь",
    });
    assert.equal(status, 503);
  } finally {
    await api.close();
  }
});

// ── editScenario (правка существующего сценария) ────────────────────────────

test("editScenario: fake LLM → применяет правку, возвращает полный массив", async () => {
  const current = [
    { type: "open_page" as const, path: "/chat" },
    {
      type: "fill" as const,
      name: "Search",
      selector: "#search",
      value: "orders",
    },
  ];
  const llm = fakeLlm([
    JSON.stringify([
      { type: "open_page", path: "/chat" },
      { type: "fill", name: "Search", selector: "#search", value: "orders" },
      { type: "element_visible", name: "Order result", text: "Order found" },
    ]),
  ]);
  const result = await editScenario(llm, current, "добавь проверку ответа");
  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[2]?.type, "element_visible");
  // Промпт должен содержать текущие шаги и инструкцию.
  const userMsg = llm.calls[0]?.messages.find((m) => m.role === "user");
  assert.ok(userMsg?.content.includes("open_page"));
  assert.ok(userMsg?.content.includes("добавь проверку ответа"));
});

test("editScenario: невалидный JSON — один ретрай, затем DraftError", async () => {
  const llm = fakeLlm(["не json", "снова не json"]);
  await assert.rejects(
    () =>
      editScenario(llm, [{ type: "open_page", path: "/chat" }], "убери всё"),
    /LLM не вернул валидные шаги после ретрая/,
  );
  assert.equal(llm.calls.length, 2);
});

test("POST /ai/draft: currentSteps+instruction → режим правки (editScenario)", async () => {
  const { store } = makeStore();
  const llm = fakeLlm([
    JSON.stringify([
      { type: "open_page", path: "/chat" },
      { type: "click", name: "Orders", text: "Orders" },
    ]),
  ]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      currentSteps: [{ type: "open_page", path: "/chat" }],
      instruction: "открой список заказов",
    });
    assert.equal(status, 200);
    const steps = json.steps as { type: string }[];
    assert.equal(steps.length, 2);
    assert.equal(steps[1]?.type, "click");
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: невалидные currentSteps → 400", async () => {
  const { store } = makeStore();
  const llm = fakeLlm(["не важно"]);
  const api = await startApi(store, llm);
  try {
    const { status, json } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      currentSteps: [{ type: "not_a_real_step" }],
      instruction: "что-нибудь поправь",
    });
    assert.equal(status, 400);
    assert.ok(Array.isArray(json.issues));
    assert.equal(llm.calls.length, 0); // LLM не вызывался — упали на валидации
  } finally {
    await api.close();
  }
});

test("POST /ai/draft: пустой instruction при currentSteps → старое поведение (description обязателен)", async () => {
  const { store } = makeStore();
  const api = await startApi(store); // llm не передан — проверяем ветвление до обращения к LLM
  try {
    const { status } = await postJson(`${api.url}/api/v1/qa/ai/draft`, {
      currentSteps: [{ type: "open_page", path: "/chat" }],
      instruction: "",
    });
    // instruction пуст → hasEditPayload=false → падаем в ветку description,
    // а LLM не сконфигурирован → 503 (не долетаем до 400 по description).
    assert.equal(status, 503);
  } finally {
    await api.close();
  }
});

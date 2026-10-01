/** Юнит-тесты именованных наборов сценариев («Мои наборы»): CRUD + валидация. */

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
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";
import { buildFanOutPlan } from "../http/routes/scenarioGroups.js";

/** Фейковый раннер: пишет вызовы enqueue, выдаёт возрастающий seq (по образцу aiAgentApi.test.ts). */
function fakeRunner(): {
  runner: Pick<Runner, "enqueue">;
  calls: Array<Record<string, unknown>>;
} {
  const calls: Array<Record<string, unknown>> = [];
  let seq = 0;
  const runner: Pick<Runner, "enqueue"> = {
    async enqueue(input: Record<string, unknown>) {
      seq += 1;
      calls.push(input);
      return {
        seq,
        suite: "",
        env: input.env as string,
        platforms: (input.platforms as string) ?? "",
        trigger: input.trigger,
        status: "queued",
        createdAt: new Date(),
      } as unknown as Awaited<ReturnType<Runner["enqueue"]>>;
    },
  };
  return { runner, calls };
}

async function setup(opts: { runner?: Pick<Runner, "enqueue"> } = {}): Promise<{
  store: Store;
  scenarioGroups: FakeCollection;
  catalogPath: string;
  url: string;
  close: () => Promise<void>;
}> {
  const scenarioGroups = new FakeCollection();
  const store = {
    scenarioGroups,
    overrides: new FakeCollection(),
    customScenarios: new FakeCollection(),
  } as unknown as Store;

  const dir = await mkdtemp(join(tmpdir(), "qa-scenario-groups-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(
    catalogPath,
    JSON.stringify({
      scenarios: [
        { id: "custom.chat-send" },
        { id: "custom.chat-guest-smoke" },
        { id: "custom.settings-export" },
      ],
    }),
    "utf8",
  );

  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner: (opts.runner ?? ({} as unknown as Runner)) as Runner,
      catalogPath,
      hitl: {} as unknown as HitlBroker,
      vault: {} as unknown as Vault,
      live: new LiveHub(),
    }),
  );
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    store,
    scenarioGroups,
    catalogPath,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function req(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

test("groups: создание валидного набора из своих custom.* тестов", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "smoke-release",
      title: "Смоук перед релизом",
      scenarioIds: ["custom.chat-send", "custom.my-test"],
    });
    assert.equal(res.status, 201);
    const group = res.json.group as {
      name: string;
      title: string;
      scenarioIds: string[];
    };
    assert.equal(group.name, "smoke-release");
    assert.equal(group.title, "Смоук перед релизом");
    assert.deepEqual(group.scenarioIds, ["custom.chat-send", "custom.my-test"]);
  } finally {
    await ctx.close();
  }
});

test("groups: невалидный slug → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "Мой Набор",
      title: "Заголовок",
      scenarioIds: ["custom.chat-send"],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: пустой scenarioIds → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "empty-set",
      title: "Пустой",
      scenarioIds: [],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: не-свой id → 400", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "bad-id",
      title: "Плохой id",
      scenarioIds: ["unknown.scenario"],
    });
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("groups: дубль name → 409", async () => {
  const ctx = await setup();
  try {
    const body = { name: "dup", title: "T", scenarioIds: ["custom.chat-send"] };
    const first = await req(`${ctx.url}/api/v1/qa/groups`, "POST", body);
    assert.equal(first.status, 201);
    const second = await req(`${ctx.url}/api/v1/qa/groups`, "POST", body);
    assert.equal(second.status, 409);
  } finally {
    await ctx.close();
  }
});

test("groups: GET отдаёт список, PUT обновляет title/scenarioIds, DELETE удаляет", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "my-set",
      title: "Мой набор",
      scenarioIds: ["custom.chat-send"],
    });

    const list = await req(`${ctx.url}/api/v1/qa/groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    const upd = await req(`${ctx.url}/api/v1/qa/groups/my-set`, "PUT", {
      title: "Переименовано",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    assert.equal(upd.status, 200);
    const updGroup = upd.json.group as { title: string; scenarioIds: string[] };
    assert.equal(updGroup.title, "Переименовано");
    assert.deepEqual(updGroup.scenarioIds, [
      "custom.chat-send",
      "custom.chat-guest-smoke",
    ]);

    const del = await req(`${ctx.url}/api/v1/qa/groups/my-set`, "DELETE");
    assert.equal(del.status, 200);
    assert.equal(ctx.scenarioGroups.docs.length, 0);
  } finally {
    await ctx.close();
  }
});

test("groups: PUT/DELETE несуществующего набора → 404", async () => {
  const ctx = await setup();
  try {
    const upd = await req(`${ctx.url}/api/v1/qa/groups/nope`, "PUT", {
      title: "X",
      scenarioIds: ["custom.chat-send"],
    });
    assert.equal(upd.status, 404);
    const del = await req(`${ctx.url}/api/v1/qa/groups/nope`, "DELETE");
    assert.equal(del.status, 404);
  } finally {
    await ctx.close();
  }
});

// ── Per-сценарий overrides (PUT /groups/:name/overrides) ────────────────────

test("overrides: сохранение валидной карты overrides", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "with-overrides",
      title: "С переопределениями",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/with-overrides/overrides`,
      "PUT",
      {
        overrides: {
          "custom.chat-send": { accountId: "acc-1", role: "admin" },
        },
      },
    );
    assert.equal(res.status, 200);
    const group = res.json.group as {
      overrides?: Record<string, { accountId?: string; role?: string }>;
    };
    assert.deepEqual(group.overrides, {
      "custom.chat-send": { accountId: "acc-1", role: "admin" },
    });
  } finally {
    await ctx.close();
  }
});

test("overrides: пустой объект очищает overrides", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "clear-me",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    await req(`${ctx.url}/api/v1/qa/groups/clear-me/overrides`, "PUT", {
      overrides: { "custom.chat-send": { env: "staging" } },
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/clear-me/overrides`,
      "PUT",
      {
        overrides: {},
      },
    );
    assert.equal(res.status, 200);
    const group = res.json.group as { overrides?: Record<string, unknown> };
    assert.deepEqual(group.overrides, {});
  } finally {
    await ctx.close();
  }
});

test("overrides: отсутствующий набор → 404", async () => {
  const ctx = await setup();
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups/nope/overrides`, "PUT", {
      overrides: {},
    });
    assert.equal(res.status, 404);
  } finally {
    await ctx.close();
  }
});

test("overrides: тело без overrides → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "needs-overrides",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/needs-overrides/overrides`,
      "PUT",
      {},
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: ссылка на сценарий, которого нет в наборе → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "narrow-set",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/narrow-set/overrides`,
      "PUT",
      { overrides: { "custom.chat-guest-smoke": { env: "staging" } } },
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: невалидная role → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "bad-role",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/bad-role/overrides`,
      "PUT",
      {
        overrides: { "custom.chat-send": { role: "superadmin" } },
      },
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: невалидный network (не пресет, не число) → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "bad-network",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/bad-network/overrides`,
      "PUT",
      { overrides: { "custom.chat-send": { network: "5g-super" } } },
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: валидный пресет и кастомный network — оба принимаются", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "net-ok",
      title: "Т",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/net-ok/overrides`,
      "PUT",
      {
        overrides: {
          "custom.chat-send": { network: "offline" },
          "custom.chat-guest-smoke": {
            network: { downloadKbps: 500, uploadKbps: 200, latencyMs: 100 },
          },
        },
      },
    );
    assert.equal(res.status, 200);
  } finally {
    await ctx.close();
  }
});

test("overrides: неизвестное поле в записи → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "unknown-field",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/unknown-field/overrides`,
      "PUT",
      { overrides: { "custom.chat-send": { foo: "bar" } } },
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: невалидные timeouts (неизвестный ключ / не число) → 400", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "bad-timeouts",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const badKey = await req(
      `${ctx.url}/api/v1/qa/groups/bad-timeouts/overrides`,
      "PUT",
      { overrides: { "custom.chat-send": { timeouts: { unknownKey: 1000 } } } },
    );
    assert.equal(badKey.status, 400);
    const badValue = await req(
      `${ctx.url}/api/v1/qa/groups/bad-timeouts/overrides`,
      "PUT",
      { overrides: { "custom.chat-send": { timeouts: { test: -5 } } } },
    );
    assert.equal(badValue.status, 400);
  } finally {
    await ctx.close();
  }
});

test("overrides: валидные timeouts принимаются (сохраняются как заготовка)", async () => {
  const ctx = await setup();
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "ok-timeouts",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/ok-timeouts/overrides`,
      "PUT",
      { overrides: { "custom.chat-send": { timeouts: { test: 120_000 } } } },
    );
    assert.equal(res.status, 200);
  } finally {
    await ctx.close();
  }
});

// ── Fan-out запуск набора (POST /groups/:name/run) ──────────────────────────

test("fan-out: без overrides — один прогон со всеми сценариями (простое поведение)", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "simple-run",
      title: "Т",
      scenarioIds: [
        "custom.chat-send",
        "custom.chat-guest-smoke",
        "custom.settings-export",
      ],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/simple-run/run`,
      "POST",
      {
        env: "staging",
      },
    );
    assert.equal(res.status, 201);
    const body = res.json as {
      runs: Array<{ seq: number; scenarios: string[]; config: unknown }>;
    };
    assert.equal(body.runs.length, 1);
    assert.deepEqual(body.runs[0]?.scenarios, [
      "custom.chat-send",
      "custom.chat-guest-smoke",
      "custom.settings-export",
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.env, "staging");
    assert.deepEqual(calls[0]?.scenarios, [
      "custom.chat-send",
      "custom.chat-guest-smoke",
      "custom.settings-export",
    ]);
  } finally {
    await ctx.close();
  }
});

test("fan-out: overrides с разным accountId разносят сценарии по разным прогонам", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "split-account",
      title: "Т",
      scenarioIds: [
        "custom.chat-send",
        "custom.chat-guest-smoke",
        "custom.settings-export",
      ],
    });
    await req(`${ctx.url}/api/v1/qa/groups/split-account/overrides`, "PUT", {
      overrides: {
        "custom.chat-send": { accountId: "acc-a" },
        "custom.chat-guest-smoke": { accountId: "acc-b" },
        // custom.settings-export без override — использует дефолт (accountId defaults).
      },
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/split-account/run`,
      "POST",
      { env: "staging", accountId: "acc-default" },
    );
    assert.equal(res.status, 201);
    const body = res.json as {
      runs: Array<{
        seq: number;
        scenarios: string[];
        config: Record<string, unknown>;
      }>;
    };
    // Три разных эффективных accountId ⇒ три прогона.
    assert.equal(body.runs.length, 3);
    assert.equal(calls.length, 3);

    const byScenario = new Map<string, (typeof body.runs)[number]>();
    for (const run of body.runs) {
      for (const s of run.scenarios) byScenario.set(s, run);
    }
    assert.equal(byScenario.get("custom.chat-send")?.config.accountId, "acc-a");
    assert.equal(
      byScenario.get("custom.chat-guest-smoke")?.config.accountId,
      "acc-b",
    );
    assert.equal(
      byScenario.get("custom.settings-export")?.config.accountId,
      "acc-default",
    );
    // Каждый прогон — ровно один сценарий (все три конфига разные).
    for (const run of body.runs) assert.equal(run.scenarios.length, 1);
  } finally {
    await ctx.close();
  }
});

test("fan-out: одинаковый эффективный конфиг у нескольких сценариев ⇒ один прогон на группу", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "two-groups",
      title: "Т",
      scenarioIds: [
        "custom.chat-send",
        "custom.chat-guest-smoke",
        "custom.settings-export",
      ],
    });
    await req(`${ctx.url}/api/v1/qa/groups/two-groups/overrides`, "PUT", {
      overrides: {
        // Оба override совпадают (accountId=acc-x) ⇒ одна группа вдвоём;
        // custom.settings-export без override использует дефолт accountId=acc-default
        // (другой) ⇒ вторая, отдельная группа. Итого 2 группы на 3 сценария.
        "custom.chat-send": { accountId: "acc-x" },
        "custom.chat-guest-smoke": { accountId: "acc-x" },
      },
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/two-groups/run`,
      "POST",
      {
        env: "staging",
        accountId: "acc-default",
      },
    );
    assert.equal(res.status, 201);
    const body = res.json as {
      runs: Array<{ seq: number; scenarios: string[] }>;
    };
    assert.equal(body.runs.length, 2);
    assert.equal(calls.length, 2);
    const grouped = body.runs.find((r) => r.scenarios.length === 2);
    assert.ok(grouped);
    assert.deepEqual(
      [...grouped!.scenarios].sort(),
      ["custom.chat-guest-smoke", "custom.chat-send"].sort(),
    );
  } finally {
    await ctx.close();
  }
});

test("fan-out: override.network разносит сценарии по прогонам, network мержится в browserState поверх дефолтного", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "net-split",
      title: "Т",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    await req(`${ctx.url}/api/v1/qa/groups/net-split/overrides`, "PUT", {
      overrides: { "custom.chat-send": { network: "offline" } },
    });
    const res = await req(`${ctx.url}/api/v1/qa/groups/net-split/run`, "POST", {
      env: "staging",
      browserState: { viewport: "1280x800", clearCookies: true },
    });
    assert.equal(res.status, 201);
    const body = res.json as { runs: Array<{ scenarios: string[] }> };
    assert.equal(body.runs.length, 2);
    assert.equal(calls.length, 2);

    const offlineCall = calls.find((c) =>
      (c.scenarios as string[]).includes("custom.chat-send"),
    );
    const plainCall = calls.find((c) =>
      (c.scenarios as string[]).includes("custom.chat-guest-smoke"),
    );
    assert.deepEqual(offlineCall?.browserState, {
      viewport: "1280x800",
      clearCookies: true,
      network: "offline",
    });
    // Второй сценарий без override.network — дефолтный browserState как есть.
    assert.deepEqual(plainCall?.browserState, {
      viewport: "1280x800",
      clearCookies: true,
    });
  } finally {
    await ctx.close();
  }
});

test("fan-out: override.env переопределяет env конкретного сценария", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "env-split",
      title: "Т",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    await req(`${ctx.url}/api/v1/qa/groups/env-split/overrides`, "PUT", {
      overrides: { "custom.chat-send": { env: "prod" } },
    });
    const res = await req(`${ctx.url}/api/v1/qa/groups/env-split/run`, "POST", {
      env: "staging",
    });
    assert.equal(res.status, 201);
    const body = res.json as {
      runs: Array<{ scenarios: string[]; config: { env: string } }>;
    };
    assert.equal(body.runs.length, 2);
    const prodRun = body.runs.find((r) => r.config.env === "prod");
    const stagingRun = body.runs.find((r) => r.config.env === "staging");
    assert.deepEqual(prodRun?.scenarios, ["custom.chat-send"]);
    assert.deepEqual(stagingRun?.scenarios, ["custom.chat-guest-smoke"]);
  } finally {
    await ctx.close();
  }
});

test("fan-out: override.timeouts разносит сценарии по прогонам, timeouts доходит до enqueue (код-ревью #32)", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "timeout-split",
      title: "Т",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    await req(`${ctx.url}/api/v1/qa/groups/timeout-split/overrides`, "PUT", {
      overrides: {
        "custom.chat-send": { timeouts: { test: 180_000, chatReply: 90_000 } },
      },
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/timeout-split/run`,
      "POST",
      { env: "staging" },
    );
    assert.equal(res.status, 201);
    const body = res.json as {
      runs: Array<{
        scenarios: string[];
        config: { timeouts?: Record<string, number> };
      }>;
    };
    // Различающийся timeouts ⇒ два прогона (процесс-уровневый env, см. leases.ts).
    assert.equal(body.runs.length, 2);
    assert.equal(calls.length, 2);

    const withTimeouts = calls.find((c) =>
      (c.scenarios as string[]).includes("custom.chat-send"),
    );
    const withoutTimeouts = calls.find((c) =>
      (c.scenarios as string[]).includes("custom.chat-guest-smoke"),
    );
    assert.deepEqual(withTimeouts?.timeouts, {
      test: 180_000,
      chatReply: 90_000,
    });
    // Сценарий без override.timeouts — enqueue вызван БЕЗ поля timeouts вовсе
    // (нет override ⇒ нет QA_TIMEOUT_* ⇒ прежнее поведение, см. leases.ts).
    assert.equal("timeouts" in (withoutTimeouts ?? {}), false);
  } finally {
    await ctx.close();
  }
});

test("fan-out: два сценария с ОДИНАКОВЫМ timeouts override — одна группа (не плодит лишние прогоны)", async () => {
  const { runner, calls } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "timeout-same",
      title: "Т",
      scenarioIds: ["custom.chat-send", "custom.chat-guest-smoke"],
    });
    await req(`${ctx.url}/api/v1/qa/groups/timeout-same/overrides`, "PUT", {
      overrides: {
        "custom.chat-send": { timeouts: { test: 180_000 } },
        "custom.chat-guest-smoke": { timeouts: { test: 180_000 } },
      },
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/timeout-same/run`,
      "POST",
      { env: "staging" },
    );
    assert.equal(res.status, 201);
    const body = res.json as { runs: Array<{ scenarios: string[] }> };
    assert.equal(body.runs.length, 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(
      [...(body.runs[0]?.scenarios ?? [])].sort(),
      ["custom.chat-guest-smoke", "custom.chat-send"].sort(),
    );
  } finally {
    await ctx.close();
  }
});

test("fan-out: отсутствующий env в теле → 400", async () => {
  const { runner } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    await req(`${ctx.url}/api/v1/qa/groups`, "POST", {
      name: "needs-env",
      title: "Т",
      scenarioIds: ["custom.chat-send"],
    });
    const res = await req(
      `${ctx.url}/api/v1/qa/groups/needs-env/run`,
      "POST",
      {},
    );
    assert.equal(res.status, 400);
  } finally {
    await ctx.close();
  }
});

test("fan-out: несуществующий набор → 404", async () => {
  const { runner } = fakeRunner();
  const ctx = await setup({ runner });
  try {
    const res = await req(`${ctx.url}/api/v1/qa/groups/nope/run`, "POST", {
      env: "staging",
    });
    assert.equal(res.status, 404);
  } finally {
    await ctx.close();
  }
});

// ── buildFanOutPlan (юнит, без HTTP) ─────────────────────────────────────────

test("buildFanOutPlan: без overrides — одна группа со всеми сценариями", () => {
  const plan = buildFanOutPlan(["a", "b", "c"], { env: "staging" });
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0]?.scenarios, ["a", "b", "c"]);
});

test("buildFanOutPlan: группирует по env+accountId+role+sessionName+network", () => {
  const plan = buildFanOutPlan(
    ["a", "b", "c", "d"],
    { env: "staging", accountId: "default" },
    {
      a: { accountId: "x" },
      b: { accountId: "x" },
      c: { role: "admin" },
      // d — без override, использует дефолт (accountId: "default")
    },
  );
  assert.equal(plan.length, 3);
  const byKey = new Map(plan.map((g) => [g.scenarios.join(","), g]));
  assert.ok(byKey.has("a,b"));
  assert.ok(byKey.has("c"));
  assert.ok(byKey.has("d"));
});

test("buildFanOutPlan: различающийся timeouts разносит сценарии по группам (процесс-уровневый env, см. код-ревью #32)", () => {
  const plan = buildFanOutPlan(
    ["a", "b", "c"],
    { env: "staging" },
    {
      a: { timeouts: { test: 120_000 } },
      b: { timeouts: { test: 120_000 } }, // тот же timeouts, что и у a ⇒ та же группа
      c: { timeouts: { test: 60_000 } }, // другой timeouts ⇒ отдельная группа
      // без override.timeouts вовсе была бы четвёртая группа — не участвует здесь
    },
  );
  assert.equal(plan.length, 2);
  const byKey = new Map(plan.map((g) => [g.scenarios.join(","), g]));
  assert.ok(byKey.has("a,b"));
  assert.ok(byKey.has("c"));
});

test("buildFanOutPlan: порядок ключей в объекте timeouts не влияет на группировку (каноническая сериализация)", () => {
  const plan = buildFanOutPlan(
    ["a", "b"],
    { env: "staging" },
    {
      a: { timeouts: { test: 1000, action: 2000 } },
      b: { timeouts: { action: 2000, test: 1000 } }, // те же значения, другой порядок ключей
    },
  );
  assert.equal(plan.length, 1, "должна получиться одна группа, а не две");
  assert.deepEqual([...plan[0]!.scenarios].sort(), ["a", "b"]);
});

test("buildFanOutPlan: без override.timeouts (только другие поля) — timeouts НЕ проставляется в конфиге группы", () => {
  const plan = buildFanOutPlan(
    ["a"],
    { env: "staging" },
    { a: { accountId: "x" } },
  );
  assert.equal(plan.length, 1);
  assert.equal(plan[0]?.config.timeouts, undefined);
});

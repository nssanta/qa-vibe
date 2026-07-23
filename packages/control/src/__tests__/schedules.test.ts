/** Юнит-тесты менеджера расписаний и CRUD /schedules. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiRouter } from "../http/api.js";
import { ScheduleManager } from "../schedules/manager.js";
import type { CronAdapter, CronTask } from "../schedules/manager.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import type { RunDoc, ScheduleDoc } from "../store/types.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection } from "./fakeMongo.js";

/** Фейковый cron-адаптер: собирает задачи, позволяет триггерить и стопить. */
function fakeCron(): {
  adapter: CronAdapter;
  jobs: { expr: string; fn: () => void | Promise<void>; stopped: boolean }[];
} {
  const jobs: {
    expr: string;
    fn: () => void | Promise<void>;
    stopped: boolean;
  }[] = [];
  const adapter: CronAdapter = {
    schedule(expr, fn): CronTask {
      const job = { expr, fn, stopped: false };
      jobs.push(job);
      return {
        stop: () => {
          job.stopped = true;
        },
      };
    },
    validate: () => true,
  };
  return { adapter, jobs };
}

/** Фейковый раннер: пишет вызовы enqueue, выдаёт возрастающий seq. */
function fakeRunner(): {
  runner: Pick<Runner, "enqueue">;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  let seq = 100;
  const runner = {
    async enqueue(input: unknown): Promise<RunDoc> {
      calls.push(input);
      return { seq: ++seq } as RunDoc;
    },
  };
  return { runner, calls };
}

test("ScheduleManager.loadAll: регистрирует только enabled-расписания", async () => {
  const schedules = new FakeCollection();
  await schedules.insertOne({
    name: "A",
    cron: "0 6 * * *",
    env: "dev",
    suite: "daily",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await schedules.insertOne({
    name: "B",
    cron: "0 7 * * *",
    env: "dev",
    suite: "smoke",
    enabled: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const store = { schedules } as unknown as Store;
  const { runner } = fakeRunner();
  const { adapter, jobs } = fakeCron();
  const mgr = new ScheduleManager({ store, runner, cron: adapter });

  const registered = await mgr.loadAll();
  assert.equal(registered, 1);
  assert.equal(jobs.length, 1);
  assert.equal(mgr.size(), 1);
});

test("ScheduleManager: срабатывание ставит прогон и пишет lastRunSeq", async () => {
  const schedules = new FakeCollection();
  await schedules.insertOne({
    name: "A",
    cron: "0 6 * * *",
    env: "dev",
    scenarios: ["web.chat-send"],
    accountId: "acc1",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const store = { schedules } as unknown as Store;
  const { runner, calls } = fakeRunner();
  const { adapter, jobs } = fakeCron();
  const mgr = new ScheduleManager({ store, runner, cron: adapter });
  await mgr.loadAll();

  await jobs[0]!.fn(); // имитируем срабатывание крона
  assert.equal(calls.length, 1);
  const input = calls[0] as {
    env: string;
    scenarios?: string[];
    accountId?: string;
    trigger: { type: string; actor?: string };
  };
  assert.equal(input.env, "dev");
  assert.deepEqual(input.scenarios, ["web.chat-send"]);
  assert.equal(input.accountId, "acc1");
  assert.equal(input.trigger.type, "schedule");
  assert.equal(input.trigger.actor, "A");

  const doc = (await schedules.findOne({ name: "A" })) as ScheduleDoc | null;
  assert.equal(doc?.lastRunSeq, 101);
  assert.ok(doc?.lastRunAt instanceof Date);
});

test("ScheduleManager.register: перерегистрация стопит старую задачу", async () => {
  const store = { schedules: new FakeCollection() } as unknown as Store;
  const { runner } = fakeRunner();
  const { adapter, jobs } = fakeCron();
  const mgr = new ScheduleManager({ store, runner, cron: adapter });

  const doc = {
    _id: new (await import("mongodb")).ObjectId(),
    name: "A",
    cron: "0 6 * * *",
    env: "dev",
    suite: "daily",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ScheduleDoc;
  mgr.register(doc);
  mgr.register(doc); // повторно — старая должна остановиться
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0]!.stopped, true);
  assert.equal(jobs[1]!.stopped, false);
  assert.equal(mgr.size(), 1);

  mgr.unregister(String(doc._id));
  assert.equal(jobs[1]!.stopped, true);
  assert.equal(mgr.size(), 0);
});

// ── CRUD API ──────────────────────────────────────────────────────────────

/** Стаб менеджера: пишет вызовы register/unregister. */
function stubManager(): {
  manager: ScheduleManager;
  regs: string[];
  unregs: string[];
} {
  const regs: string[] = [];
  const unregs: string[] = [];
  const manager = {
    register: (d: ScheduleDoc) => {
      regs.push(d.name);
      return true;
    },
    unregister: (id: string) => {
      unregs.push(id);
    },
  } as unknown as ScheduleManager;
  return { manager, regs, unregs };
}

async function startApi(
  store: Store,
  manager?: ScheduleManager,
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
      ...(manager ? { scheduleManager: manager } : {}),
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

test("POST /schedules: валидное расписание → 201 и register вызван", async () => {
  const store = { schedules: new FakeCollection() } as unknown as Store;
  const { manager, regs } = stubManager();
  const api = await startApi(store, manager);
  try {
    const { status, json } = await req(
      `${api.url}/api/v1/qa/schedules`,
      "POST",
      { name: "Nightly", cron: "0 6 * * *", env: "dev", suite: "daily" },
    );
    assert.equal(status, 201);
    assert.equal((json.schedule as { name: string }).name, "Nightly");
    assert.deepEqual(regs, ["Nightly"]);
  } finally {
    await api.close();
  }
});

test("POST /schedules: невалидный cron → 400", async () => {
  const store = { schedules: new FakeCollection() } as unknown as Store;
  const api = await startApi(store);
  try {
    const { status } = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      name: "Bad",
      cron: "не крон",
      env: "dev",
      suite: "daily",
    });
    assert.equal(status, 400);
  } finally {
    await api.close();
  }
});

test("POST /schedules: без suite и scenarios → 400", async () => {
  const store = { schedules: new FakeCollection() } as unknown as Store;
  const api = await startApi(store);
  try {
    const { status } = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      name: "Empty",
      cron: "0 6 * * *",
      env: "dev",
    });
    assert.equal(status, 400);
  } finally {
    await api.close();
  }
});

test("PUT/DELETE /schedules/:id: обновление и удаление", async () => {
  const schedules = new FakeCollection();
  const store = { schedules } as unknown as Store;
  const { manager, regs, unregs } = stubManager();
  const api = await startApi(store, manager);
  try {
    const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      name: "S",
      cron: "0 6 * * *",
      env: "dev",
      suite: "daily",
    });
    const id = (created.json.schedule as { _id: string })._id;

    const upd = await req(`${api.url}/api/v1/qa/schedules/${id}`, "PUT", {
      name: "S2",
      cron: "0 7 * * *",
      env: "prod",
      suite: "smoke",
      enabled: false,
    });
    assert.equal(upd.status, 200);
    assert.equal((upd.json.schedule as { name: string }).name, "S2");
    assert.equal((upd.json.schedule as { enabled: boolean }).enabled, false);
    assert.ok(regs.includes("S2"));

    const del = await req(`${api.url}/api/v1/qa/schedules/${id}`, "DELETE");
    assert.equal(del.status, 200);
    assert.ok(unregs.includes(String(id)));
    assert.equal(schedules.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("PUT /schedules/:id: частичный тумблер enabled не валится и не затирает поля", async () => {
  const schedules = new FakeCollection();
  const store = { schedules } as unknown as Store;
  const { manager } = stubManager();
  const api = await startApi(store, manager);
  try {
    const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      name: "S",
      cron: "0 6 * * *",
      env: "dev",
      scenarios: ["web.smoke"],
      accountId: "acc1",
      enabled: true,
    });
    const id = (created.json.schedule as { _id: string })._id;

    // Тумблер шлёт ТОЛЬКО {enabled}; раньше это валилось на «name обязателен».
    const off = await req(`${api.url}/api/v1/qa/schedules/${id}`, "PUT", {
      enabled: false,
    });
    assert.equal(off.status, 200);
    const s1 = off.json.schedule as {
      enabled: boolean;
      name: string;
      scenarios?: string[];
      accountId?: string;
    };
    assert.equal(s1.enabled, false);
    assert.equal(s1.name, "S"); // не потеряно
    assert.deepEqual(s1.scenarios, ["web.smoke"]); // не затёрто дефолтом
    assert.equal(s1.accountId, "acc1"); // не затёрто дефолтом

    const on = await req(`${api.url}/api/v1/qa/schedules/${id}`, "PUT", {
      enabled: true,
    });
    assert.equal(on.status, 200);
    assert.equal((on.json.schedule as { enabled: boolean }).enabled, true);
    assert.deepEqual(
      (on.json.schedule as { scenarios?: string[] }).scenarios,
      ["web.smoke"],
    );
  } finally {
    await api.close();
  }
});

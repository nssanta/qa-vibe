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
    assert.deepEqual((on.json.schedule as { scenarios?: string[] }).scenarios, [
      "web.smoke",
    ]);
  } finally {
    await api.close();
  }
});

async function projectScheduleStore(targets: Record<string, unknown>[]) {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const schedules = new FakeCollection();
  const browserProfiles = new FakeCollection();
  const { insertedId: projectId } = await projects.insertOne({
    name: "Fixture project",
    isDefault: true,
    createdAt: new Date(),
    targets,
    activeTargetId: targets[0]?.id,
    packRefs: [{ id: "generic-web", version: "1" }],
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(projectId) } },
    { upsert: true },
  );
  return {
    store: {
      projects,
      settings,
      schedules,
      browserProfiles,
    } as unknown as Store,
    projects,
    settings,
    schedules,
    browserProfiles,
    projectId,
  };
}

const safeTarget = {
  id: "local",
  name: "Local fixture",
  env: "local",
  webUrl: "http://127.0.0.1:12345",
  riskClass: "safe",
};
const validSchedule = {
  name: "Local check",
  cron: "0 6 * * *",
  env: "local",
  suite: "smoke",
};

test("schedules reject malformed values rather than coerce or silently discard them", async () => {
  const { store, schedules } = await projectScheduleStore([safeTarget]);
  const api = await startApi(store);
  try {
    for (const bad of [
      { enabled: "false" },
      { scenarios: "custom.one" },
      { scenarios: [42] },
      { accountId: { $ne: null } },
      { accountRole: "root" },
      { sessionName: 123 },
      { browserProfile: true },
      { browserState: [] },
      { browserState: { clearCookies: "false" } },
      { browserState: { viewport: "0x10" } },
      { browserState: { network: { latencyMs: -1 } } },
      { webhookUrl: "javascript:alert(1)" },
      { safetyMode: "yes" },
    ]) {
      const response = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
        ...validSchedule,
        ...bad,
      });
      assert.equal(response.status, 400, JSON.stringify(bad));
    }
    assert.equal(schedules.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("schedules require an exact matching environment and disambiguate duplicate targets", async () => {
  const { store, schedules } = await projectScheduleStore([
    safeTarget,
    { ...safeTarget, id: "local-2" },
  ]);
  const api = await startApi(store);
  try {
    for (const body of [
      validSchedule,
      { ...validSchedule, env: "missing" },
      { ...validSchedule, targetId: "missing" },
    ]) {
      assert.equal(
        (await req(`${api.url}/api/v1/qa/schedules`, "POST", body)).status,
        400,
      );
    }
    const response = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      ...validSchedule,
      targetId: "local-2",
    });
    assert.equal(response.status, 201);
    assert.equal(
      (schedules.docs[0]?.executionContext as ScheduleDoc["executionContext"])
        ?.targetId,
      "local-2",
    );
    const id = (response.json.schedule as { _id: string })._id;
    assert.equal(
      (
        await req(`${api.url}/api/v1/qa/schedules/${id}`, "PUT", {
          enabled: false,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await req(`${api.url}/api/v1/qa/schedules/${id}`, "PUT", {
          enabled: true,
        })
      ).status,
      200,
    );
  } finally {
    await api.close();
  }
});

test("live schedules retain safety and trusted origins, and changes require renewed confirmation", async () => {
  const target = {
    ...safeTarget,
    riskClass: "live",
    allowedOrigins: ["https://sso.example.test"],
  };
  const { store, projects, projectId } = await projectScheduleStore([target]);
  const api = await startApi(store);
  try {
    assert.equal(
      (await req(`${api.url}/api/v1/qa/schedules`, "POST", validSchedule))
        .status,
      400,
    );
    const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      ...validSchedule,
      safetyMode: "confirmed",
    });
    assert.equal(created.status, 201);
    const schedule = created.json.schedule as ScheduleDoc & { _id: string };
    assert.equal(schedule.executionContext?.target.riskClass, "live");
    assert.deepEqual(
      schedule.executionContext?.target.allowedOrigins,
      target.allowedOrigins,
    );
    assert.equal(schedule.executionContext?.safetyMode, "confirmed");
    const endpoint = `${api.url}/api/v1/qa/schedules/${schedule._id}`;
    assert.equal((await req(endpoint, "PUT", { name: "Renamed" })).status, 200);
    assert.equal(
      (await req(endpoint, "PUT", { suite: "different" })).status,
      400,
    );
    await projects.updateOne(
      { _id: projectId },
      {
        $set: {
          targets: [{ ...target, webUrl: "https://different.example.test" }],
        },
      },
    );
    assert.equal((await req(endpoint, "PUT", { enabled: true })).status, 400);
    assert.equal(
      (await req(endpoint, "PUT", { enabled: true, safetyMode: "confirmed" }))
        .status,
      200,
    );
    await projects.updateOne({ _id: projectId }, { $set: { targets: [] } });
    assert.equal((await req(endpoint, "PUT", { enabled: false })).status, 200);
    assert.equal((await req(endpoint, "PUT", { enabled: true })).status, 400);
  } finally {
    await api.close();
  }
});

test("deleting another project's schedule cannot unregister its timer", async () => {
  const { store, schedules } = await projectScheduleStore([safeTarget]);
  const { insertedId } = await schedules.insertOne({
    ...validSchedule,
    projectId: "foreign-project",
    enabled: true,
  });
  const { manager, unregs } = stubManager();
  const api = await startApi(store, manager);
  try {
    assert.equal(
      (await req(`${api.url}/api/v1/qa/schedules/${insertedId}`, "DELETE"))
        .status,
      404,
    );
    assert.equal(schedules.docs.length, 1);
    assert.deepEqual(unregs, []);
  } finally {
    await api.close();
  }
});

test("schedule creation captures the named browser profile before an active-project switch", async () => {
  const { store, browserProfiles, projectId } = await projectScheduleStore([
    safeTarget,
  ]);
  await browserProfiles.insertOne({
    name: "mobile",
    projectId: String(projectId),
    device: "Pixel 7",
    network: "slow-3g",
  });
  const api = await startApi(store);
  try {
    const response = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      ...validSchedule,
      browserProfile: "mobile",
      browserState: { network: "fast-3g" },
      scenarios: [" custom.first "],
    });
    assert.equal(response.status, 201);
    const schedule = response.json.schedule as ScheduleDoc;
    assert.deepEqual(schedule.browserState, {
      device: "Pixel 7",
      network: "fast-3g",
    });
    assert.deepEqual(schedule.scenarios, ["custom.first"]);
  } finally {
    await api.close();
  }
});

test("unregistered schedule callbacks cannot enqueue a late run", async () => {
  const { store, schedules } = await projectScheduleStore([safeTarget]);
  const { runner, calls } = fakeRunner();
  const { adapter, jobs } = fakeCron();
  const manager = new ScheduleManager({
    store: { schedules } as unknown as Store,
    runner,
    cron: adapter,
  });
  const result = await schedules.insertOne({ ...validSchedule, enabled: true });
  manager.register(
    (await schedules.findOne({
      _id: result.insertedId,
    })) as unknown as ScheduleDoc,
  );
  manager.unregister(String(result.insertedId));
  await jobs[0]!.fn();
  assert.equal(calls.length, 0);
});

test("legacy schedules cannot drift to the active project and deleted projects cannot keep firing", async () => {
  const { store, schedules, projects, projectId } = await projectScheduleStore([
    safeTarget,
  ]);
  const { runner, calls } = fakeRunner();
  const { adapter, jobs } = fakeCron();
  const manager = new ScheduleManager({ store, runner, cron: adapter });
  await schedules.insertOne({ ...validSchedule, enabled: true });
  await manager.loadAll();
  await jobs[0]!.fn();
  assert.equal(calls.length, 0);
  manager.stopAll();
  const doc = schedules.docs[0]!;
  doc.executionContext = {
    projectId: String(projectId),
    targetId: safeTarget.id,
    target: safeTarget,
    packRefs: [{ id: "generic-web", version: "1" }],
    safetyMode: "safe",
  };
  manager.register(doc as unknown as ScheduleDoc);
  await jobs[1]!.fn();
  assert.equal(calls.length, 1);
  await projects.deleteOne({ _id: projectId });
  await jobs[1]!.fn();
  assert.equal(calls.length, 1);
  manager.stopAll();
});

test("editing a paused live schedule cannot reuse approval for different tests, accounts, or browser state", async () => {
  const { store } = await projectScheduleStore([
    { ...safeTarget, riskClass: "live" },
  ]);
  const api = await startApi(store);
  try {
    for (const change of [
      { suite: "different-suite" },
      { scenarios: ["custom.changed"] },
      { cron: "* * * * *" },
      { accountId: "different@example.test" },
      { browserProfile: "different-profile" },
      { browserState: { userAgent: "changed-agent" } },
    ]) {
      const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
        ...validSchedule,
        safetyMode: "confirmed",
      });
      assert.equal(created.status, 201);
      const id = (created.json.schedule as { _id: string })._id;
      const endpoint = `${api.url}/api/v1/qa/schedules/${id}`;
      const pausedEdit = await req(endpoint, "PUT", {
        enabled: false,
        ...change,
      });
      assert.equal(pausedEdit.status, 200);
      assert.equal(
        (pausedEdit.json.schedule as ScheduleDoc).executionContext?.safetyMode,
        "safe",
      );
      assert.equal(
        (await req(endpoint, "PUT", { enabled: true })).status,
        400,
        JSON.stringify(change),
      );
      assert.equal(
        (await req(endpoint, "PUT", { enabled: true, safetyMode: "confirmed" }))
          .status,
        200,
      );
    }
  } finally {
    await api.close();
  }
});

test("disabled target edits capture the chosen exact target and invalidate prior live approval", async () => {
  const { store } = await projectScheduleStore([
    { ...safeTarget, riskClass: "live" },
    {
      ...safeTarget,
      id: "second",
      riskClass: "live",
      webUrl: "https://second.example.test",
    },
  ]);
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      ...validSchedule,
      targetId: "local",
      safetyMode: "confirmed",
    });
    assert.equal(created.status, 201);
    const endpoint = `${api.url}/api/v1/qa/schedules/${(created.json.schedule as { _id: string })._id}`;
    const edited = await req(endpoint, "PUT", {
      enabled: false,
      targetId: "second",
    });
    assert.equal(edited.status, 200);
    const context = (edited.json.schedule as ScheduleDoc).executionContext;
    assert.equal(context?.targetId, "second");
    assert.equal(context?.target.webUrl, "https://second.example.test");
    assert.equal(context?.safetyMode, "safe");
    assert.equal((await req(endpoint, "PUT", { enabled: true })).status, 400);
  } finally {
    await api.close();
  }
});

test("changing a schedule browser profile replaces the old resolved state and keeps only explicit new overrides", async () => {
  const { store, browserProfiles, projectId } = await projectScheduleStore([
    safeTarget,
  ]);
  await browserProfiles.insertOne({
    name: "desktop",
    projectId: String(projectId),
    viewport: { width: 1440, height: 900 },
    network: "slow-3g",
  });
  await browserProfiles.insertOne({
    name: "mobile",
    projectId: String(projectId),
    viewport: { width: 390, height: 844 },
    network: "fast-3g",
  });
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/schedules`, "POST", {
      ...validSchedule,
      browserProfile: "desktop",
    });
    assert.equal(created.status, 201);
    const endpoint = `${api.url}/api/v1/qa/schedules/${(created.json.schedule as { _id: string })._id}`;
    assert.deepEqual((created.json.schedule as ScheduleDoc).browserState, {
      viewport: "1440x900",
      network: "slow-3g",
    });
    const mobile = await req(endpoint, "PUT", { browserProfile: "mobile" });
    assert.equal(mobile.status, 200);
    assert.deepEqual((mobile.json.schedule as ScheduleDoc).browserState, {
      viewport: "390x844",
      network: "fast-3g",
    });
    await browserProfiles.updateOne(
      { name: "mobile" },
      { $set: { device: "Pixel 7" } },
    );
    const rename = await req(endpoint, "PUT", { name: "Same snapshot" });
    assert.deepEqual((rename.json.schedule as ScheduleDoc).browserState, {
      viewport: "390x844",
      network: "fast-3g",
    });
    const explicit = await req(endpoint, "PUT", {
      browserProfile: "desktop",
      browserState: { network: "offline" },
    });
    assert.deepEqual((explicit.json.schedule as ScheduleDoc).browserState, {
      viewport: "1440x900",
      network: "offline",
    });
    const cleared = await req(endpoint, "PUT", { browserProfile: "" });
    assert.equal(
      (cleared.json.schedule as ScheduleDoc).browserState,
      undefined,
    );
  } finally {
    await api.close();
  }
});

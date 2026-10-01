/**
 * Юнит-тесты именованных профилей браузера (задача #31): CRUD + валидация,
 * идемпотентность builtin-сида, слияние профиля с явным browserState
 * (мержинг + приоритет) и резолв профиля в Runner.enqueue (включая
 * сериализацию engine/channel/device в env — см. runnerPool.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import { Runner as RunnerClass } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection, type Doc } from "./fakeMongo.js";
import {
  BUILTIN_BROWSER_PROFILES,
  ensureBuiltinBrowserProfiles,
  findBrowserProfileByName,
} from "../store/browserProfiles.js";
import {
  browserProfileToState,
  mergeBrowserState,
} from "../runner/browserProfile.js";
import type { BrowserProfileDoc } from "../store/types.js";

function makeStore(): {
  store: Store;
  browserProfiles: FakeCollection;
} {
  const browserProfiles = new FakeCollection();
  const store = { browserProfiles } as unknown as Store;
  return { store, browserProfiles };
}

async function startApi(
  store: Store,
  runner: Runner = {} as unknown as Runner,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner,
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

// ── CRUD /browser-profiles ──────────────────────────────────────────────────

test("browser-profiles: создание валидного профиля (engine+viewport+network)", async () => {
  const { store, browserProfiles } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "custom-desktop",
      title: "Кастомный десктоп",
      engine: "firefox",
      viewport: { width: 1440, height: 900 },
      network: "slow-3g",
    });
    assert.equal(res.status, 201);
    const profile = res.json.profile as BrowserProfileDoc;
    assert.equal(profile.name, "custom-desktop");
    assert.equal(profile.title, "Кастомный десктоп");
    assert.equal(profile.engine, "firefox");
    assert.deepEqual(profile.viewport, { width: 1440, height: 900 });
    assert.equal(profile.network, "slow-3g");
    assert.equal(browserProfiles.docs.length, 1);
  } finally {
    await api.close();
  }
});

test("browser-profiles: невалидный slug → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "Мой Профиль",
      title: "X",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("browser-profiles: пустой title → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "no-title",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("browser-profiles: невалидный engine → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "bad-engine",
      title: "X",
      engine: "opera",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("browser-profiles: невалидный viewport (нецелые/неположительные) → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const bad1 = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "bad-vp-1",
      title: "X",
      viewport: { width: 100.5, height: 800 },
    });
    assert.equal(bad1.status, 400);
    const bad2 = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "bad-vp-2",
      title: "X",
      viewport: { width: -10, height: 800 },
    });
    assert.equal(bad2.status, 400);
  } finally {
    await api.close();
  }
});

test("browser-profiles: невалидный network → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "bad-network",
      title: "X",
      network: "fast-4g",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("browser-profiles: дубль name → 409", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const first = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "dup",
      title: "Первый",
    });
    assert.equal(first.status, 201);
    const second = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "dup",
      title: "Второй",
    });
    assert.equal(second.status, 409);
  } finally {
    await api.close();
  }
});

test("browser-profiles: GET список + PUT (полная замена, снимает незаданные поля) + DELETE", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "edit-me",
      title: "Исходный",
      engine: "chromium",
      device: "Pixel 7",
    });
    const list = await req(`${api.url}/api/v1/qa/browser-profiles`, "GET");
    assert.equal((list.json.profiles as unknown[]).length, 1);

    // PUT без engine/device — снимает их (полная замена, как у /groups/:name).
    const upd = await req(
      `${api.url}/api/v1/qa/browser-profiles/edit-me`,
      "PUT",
      { title: "Обновлённый", channel: "chrome" },
    );
    assert.equal(upd.status, 200);
    const updated = upd.json.profile as BrowserProfileDoc;
    assert.equal(updated.title, "Обновлённый");
    assert.equal(updated.channel, "chrome");
    assert.equal(updated.engine, undefined);
    assert.equal(updated.device, undefined);

    const del = await req(
      `${api.url}/api/v1/qa/browser-profiles/edit-me`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    const list2 = await req(`${api.url}/api/v1/qa/browser-profiles`, "GET");
    assert.equal((list2.json.profiles as unknown[]).length, 0);
  } finally {
    await api.close();
  }
});

test("browser-profiles: PUT/DELETE несуществующего профиля → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const upd = await req(`${api.url}/api/v1/qa/browser-profiles/nope`, "PUT", {
      title: "X",
    });
    assert.equal(upd.status, 404);
    const del = await req(
      `${api.url}/api/v1/qa/browser-profiles/nope`,
      "DELETE",
    );
    assert.equal(del.status, 404);
  } finally {
    await api.close();
  }
});

test("browser-profiles: одинаковый name в РАЗНЫХ проектах — оба создаются, без ложного 409", async () => {
  // Нужны store.projects/store.settings (POST/activate /projects) — в отличие
  // от остальных тестов файла, где скоуп по умолчанию no-op (см. hasProjectSupport).
  const store = {
    browserProfiles: new FakeCollection(),
    projects: new FakeCollection(),
    settings: new FakeCollection(),
    // POST /projects сеет шаблоны галереи в customScenarios (см. projects.ts
    // seedProjectTemplates) — коллекция нужна, даже если её содержимое не
    // проверяется этим тестом.
    customScenarios: new FakeCollection(),
  } as unknown as Store;
  const api = await startApi(store);
  try {
    const g1 = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "shared-name",
      title: "Дефолт-версия",
    });
    assert.equal(g1.status, 201);

    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");

    const g2 = await req(`${api.url}/api/v1/qa/browser-profiles`, "POST", {
      name: "shared-name",
      title: "Иное-версия",
    });
    assert.equal(g2.status, 201);
  } finally {
    await api.close();
  }
});

// ── Идемпотентность builtin-сида ────────────────────────────────────────────

test("ensureBuiltinBrowserProfiles: сеет все builtin-профили, повторный вызов — идемпотентно (без дублей)", async () => {
  const { store, browserProfiles } = makeStore();
  const projectId = new ObjectId().toHexString();

  await ensureBuiltinBrowserProfiles(store, projectId);
  assert.equal(browserProfiles.docs.length, BUILTIN_BROWSER_PROFILES.length);

  const names = browserProfiles.docs.map((d) => d.name).sort();
  assert.deepEqual(
    names,
    [...BUILTIN_BROWSER_PROFILES.map((s) => s.name)].sort(),
  );
  assert.ok(browserProfiles.docs.every((d) => d.projectId === projectId));

  const desktopChrome = browserProfiles.docs.find(
    (d) => d.name === "desktop-chrome",
  );
  assert.equal(desktopChrome?.engine, "chromium");
  assert.equal(desktopChrome?.device, undefined);

  const iphone = browserProfiles.docs.find((d) => d.name === "iphone-15");
  assert.equal(iphone?.device, "iPhone 15");

  const pixel = browserProfiles.docs.find((d) => d.name === "pixel-7");
  assert.equal(pixel?.device, "Pixel 7");

  const slow3g = browserProfiles.docs.find((d) => d.name === "slow-3g-desktop");
  assert.equal(slow3g?.network, "slow-3g");

  // Повторный вызов — идемпотентно, без дублей.
  await ensureBuiltinBrowserProfiles(store, projectId);
  assert.equal(browserProfiles.docs.length, BUILTIN_BROWSER_PROFILES.length);
});

/**
 * FakeCollection-стаб: insertOne бросает duplicate key (code 11000) для
 * ВТОРОЙ вставки документа с ТЕМ ЖЕ (name, projectId) — эмуляция гонки
 * параллельного старта двух процессов control-plane на compound-уникальном
 * индексе (см. store/mongo.ts). По образцу `UniqueDefaultProjectsCollection`
 * в projects.test.ts.
 */
class RacingBrowserProfilesCollection extends FakeCollection {
  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    const clash = this.docs.some(
      (d) => d.name === doc.name && d.projectId === doc.projectId,
    );
    if (clash) {
      throw Object.assign(
        new Error(
          "E11000 duplicate key error collection: qa_db.browser_profiles index: name_1_projectId_1 dup key",
        ),
        { code: 11000 },
      );
    }
    return super.insertOne(doc);
  }
}

test("ensureBuiltinBrowserProfiles: гонка параллельного старта (duplicate key) — не падает, не плодит дубль", async () => {
  const browserProfiles = new RacingBrowserProfilesCollection();
  const store = { browserProfiles } as unknown as Store;
  const projectId = new ObjectId().toHexString();

  // Конкурент уже успел вставить ОДИН из builtin-профилей первым.
  const first = BUILTIN_BROWSER_PROFILES[0]!;
  browserProfiles.docs.push({
    _id: new ObjectId(),
    name: first.name,
    title: first.title,
    projectId,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  await assert.doesNotReject(() =>
    ensureBuiltinBrowserProfiles(store, projectId),
  );
  assert.equal(browserProfiles.docs.length, BUILTIN_BROWSER_PROFILES.length);
});

// ── mergeBrowserState / browserProfileToState (приоритет слияния) ──────────

test("browserProfileToState: конвертирует viewport {width,height} в строку WIDTHxHEIGHT, переносит остальные поля", () => {
  const profile: BrowserProfileDoc = {
    name: "p",
    title: "P",
    engine: "webkit",
    channel: "chrome",
    device: "iPhone 15",
    viewport: { width: 390, height: 844 },
    network: "slow-3g",
    clearCache: true,
    clearCookies: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  assert.deepEqual(browserProfileToState(profile), {
    engine: "webkit",
    channel: "chrome",
    device: "iPhone 15",
    viewport: "390x844",
    network: "slow-3g",
    clearCache: true,
    clearCookies: true,
  });
});

test("browserProfileToState: пустой профиль (без полей) → пустой фрагмент", () => {
  const profile: BrowserProfileDoc = {
    name: "p",
    title: "P",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  assert.deepEqual(browserProfileToState(profile), {});
});

test("mergeBrowserState: ни профиля, ни явного состояния → undefined", () => {
  assert.equal(mergeBrowserState(undefined, undefined), undefined);
  assert.equal(mergeBrowserState({}, undefined), undefined);
});

test("mergeBrowserState: только профиль → результат равен профилю", () => {
  const profileState = { engine: "firefox" as const, viewport: "1280x800" };
  assert.deepEqual(mergeBrowserState(profileState, undefined), profileState);
});

test("mergeBrowserState: только явное состояние (без профиля) → результат равен явному", () => {
  const explicit = { userAgent: "UA/1.0", clearCookies: true };
  assert.deepEqual(mergeBrowserState(undefined, explicit), explicit);
});

test("mergeBrowserState: явное ПОБЕЖДАЕТ профиль поле-в-поле, непересекающиеся поля сохраняются с обеих сторон", () => {
  const profileState = {
    engine: "chromium" as const,
    device: "Pixel 7",
    network: "slow-3g" as const,
    viewport: "412x915",
  };
  const explicit = {
    network: "fast-3g" as const,
    userAgent: "Custom/1.0",
  };
  const merged = mergeBrowserState(profileState, explicit);
  assert.deepEqual(merged, {
    engine: "chromium",
    device: "Pixel 7",
    // network из explicit побеждает network профиля.
    network: "fast-3g",
    viewport: "412x915",
    // Поле, которого не было в профиле, добавляется из explicit.
    userAgent: "Custom/1.0",
  });
});

test("mergeBrowserState: явный объект {} (заданы поля, но пустой) — профиль остаётся базой", () => {
  const profileState = { engine: "webkit" as const };
  const merged = mergeBrowserState(profileState, {});
  assert.deepEqual(merged, { engine: "webkit" });
});

// ── findBrowserProfileByName (скоуп активного проекта) ──────────────────────

test("findBrowserProfileByName: находит по имени, не находит несуществующее", async () => {
  const { store } = makeStore();
  await store.browserProfiles.insertOne({
    name: "my-profile",
    title: "T",
    engine: "chromium",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const found = await findBrowserProfileByName(store, "my-profile");
  assert.equal(found?.name, "my-profile");
  const notFound = await findBrowserProfileByName(store, "nope");
  assert.equal(notFound, null);
});

// ── Runner.enqueue: резолв browserProfile + слияние с явным browserState ───

test("Runner.enqueue: browserProfile резолвится и мержится в browserState (явное поле побеждает)", async () => {
  const runs = new FakeCollection();
  const browserProfiles = new FakeCollection();
  await browserProfiles.insertOne({
    name: "mobile",
    title: "Mobile",
    engine: "chromium",
    device: "Pixel 7",
    network: "slow-3g",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const store = {
    runs,
    browserProfiles,
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });

  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    trigger: { type: "api" },
    browserProfile: "mobile",
    browserState: { network: "fast-3g" }, // явное — должно победить профиль
  });

  assert.equal(doc.browserProfile, "mobile");
  assert.deepEqual(doc.browserState, {
    engine: "chromium",
    device: "Pixel 7",
    network: "fast-3g", // явное побеждает профильное slow-3g
  });
  assert.deepEqual(runs.docs[0]?.browserState, doc.browserState);
});

test("Runner.enqueue: неизвестный browserProfile — тихий игнор, browserState остаётся явным (прогон не падает)", async () => {
  const runs = new FakeCollection();
  const browserProfiles = new FakeCollection();
  const store = {
    runs,
    browserProfiles,
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });

  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    trigger: { type: "api" },
    browserProfile: "nonexistent",
    browserState: { userAgent: "UA" },
  });

  assert.equal(doc.browserProfile, "nonexistent");
  assert.deepEqual(doc.browserState, { userAgent: "UA" });
});

test("Runner.enqueue: повтор с executionContext не перечитывает профиль активного проекта", async () => {
  const runs = new FakeCollection();
  const browserProfiles = new FakeCollection();
  await browserProfiles.insertOne({
    name: "mobile",
    title: "Чужой новый профиль",
    network: "offline",
  });
  const store = {
    runs,
    browserProfiles,
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });
  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    trigger: { type: "schedule" },
    browserProfile: "mobile",
    browserState: { network: "fast-3g", userAgent: "snapshot" },
    executionContext: {
      projectId: "project-a",
      targetId: "target-a",
      target: {
        id: "target-a",
        name: "dev",
        env: "dev",
        webUrl: "https://example.test",
      },
      packRefs: [{ id: "generic-web", version: "1" }],
      browserProfile: "mobile",
      safetyMode: "safe",
    },
  });
  assert.deepEqual(doc.browserState, {
    network: "fast-3g",
    userAgent: "snapshot",
  });
});

test("Runner.enqueue: живая цель требует confirmed для любого запуска", async () => {
  const store = {
    runs: new FakeCollection(),
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });
  await assert.rejects(
    () =>
      runner.enqueue({
        suite: "daily",
        env: "production",
        trigger: { type: "api" },
        executionContext: {
          projectId: "project-a",
          targetId: "target-live",
          target: {
            id: "target-live",
            name: "Основной сайт",
            env: "production",
            webUrl: "https://example.test",
            riskClass: "live",
          },
          packRefs: [{ id: "generic-web", version: "1" }],
          safetyMode: "safe",
        },
      }),
    /требует явного safetyMode=confirmed/,
  );
});

test("Runner.enqueue: target snapshot и запрошенный env не расходятся молча", async () => {
  const store = {
    runs: new FakeCollection(),
    nextRunSeq: async () => 1,
  } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });
  await assert.rejects(
    () =>
      runner.enqueue({
        suite: "daily",
        env: "dev",
        trigger: { type: "api" },
        executionContext: {
          projectId: "project-a",
          targetId: "target-stage",
          target: {
            id: "target-stage",
            name: "Staging",
            env: "staging",
            webUrl: "https://staging.example.test",
            riskClass: "safe",
          },
          packRefs: [{ id: "generic-web", version: "1" }],
          safetyMode: "safe",
        },
      }),
    /имеет env=staging, но запуск запросил env=dev/,
  );
});

test("Runner.enqueue: без browserProfile и без browserState — ключи отсутствуют в RunDoc (байт-в-байт прежнее поведение)", async () => {
  const runs = new FakeCollection();
  const store = { runs, nextRunSeq: async () => 1 } as unknown as Store;
  const runner = new RunnerClass(store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 5,
  });

  const doc = await runner.enqueue({
    suite: "daily",
    env: "dev",
    trigger: { type: "api" },
  });

  assert.equal(doc.browserState, undefined);
  assert.equal(doc.browserProfile, undefined);
  assert.equal("browserState" in runs.docs[0]!, false);
  assert.equal("browserProfile" in runs.docs[0]!, false);
});

// ── POST /groups/:name/run: browserProfile прокидывается в enqueue fan-out ──

test("POST /groups/:name/run: browserProfile передаётся в КАЖДЫЙ прогон fan-out'а", async () => {
  const scenarioGroups = new FakeCollection();
  const store = {
    scenarioGroups,
    overrides: new FakeCollection(),
    customScenarios: new FakeCollection(),
  } as unknown as Store;
  await scenarioGroups.insertOne({
    name: "smoke",
    title: "Смоук",
    scenarioIds: ["custom.a", "custom.b"],
    createdAt: new Date(),
    updatedAt: new Date(),
    overrides: {
      "custom.b": { network: "offline" }, // разводит на 2 группы fan-out
    },
  });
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
        platforms: "",
        trigger: input.trigger,
        status: "queued",
        createdAt: new Date(),
      } as unknown as Awaited<ReturnType<Runner["enqueue"]>>;
    },
  };
  const api = await startApi(store, runner as Runner);
  try {
    const res = await req(`${api.url}/api/v1/qa/groups/smoke/run`, "POST", {
      env: "dev",
      browserProfile: "mobile-preset",
    });
    assert.equal(res.status, 201);
    assert.equal(calls.length, 2); // fan-out развело по network override
    assert.ok(calls.every((c) => c.browserProfile === "mobile-preset"));
  } finally {
    await api.close();
  }
});

test("Runner.enqueue: unclassified legacy production snapshots still require confirmation", async () => {
  const runs = new FakeCollection();
  const runner = new RunnerClass(
    { runs, nextRunSeq: async () => 1 } as unknown as Store,
    {
      e2eDir: "/tmp",
      artifactsDir: "/tmp",
      retentionRuns: 5,
    },
  );
  const executionContext = {
    projectId: "project-a",
    targetId: "target-live",
    target: {
      id: "target-live",
      name: "Legacy production",
      env: "prod",
      webUrl: "https://example.test",
    },
    packRefs: [{ id: "generic-web", version: "1" }],
    safetyMode: "safe" as const,
  };
  await assert.rejects(
    () =>
      runner.enqueue({
        suite: "daily",
        env: "prod",
        trigger: { type: "schedule" },
        executionContext,
      }),
    /safetyMode=confirmed/,
  );
  assert.equal(runs.docs.length, 0);
  const confirmed = await runner.enqueue({
    suite: "daily",
    env: "prod",
    trigger: { type: "schedule" },
    executionContext: { ...executionContext, safetyMode: "confirmed" },
  });
  assert.equal(confirmed.status, "queued");
});

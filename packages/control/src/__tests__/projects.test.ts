/**
 * Юнит-тесты фундамента «Проекты» + «Профиль цели» (мульти-проектность, БЕЗ
 * привязки к maracuya): CRUD /projects*, добавление/активация целей, сид
 * дефолтного проекта и сид шаблонов галереи для новых проектов, резолв
 * gatewayTarget ИЗ активного проекта (де-хардкод BUILTIN) и скоуп
 * runs/custom-scenarios/scenario-groups по активному проекту (с фолбэком
 * «доки без projectId → дефолтный проект», обратная совместимость).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { ObjectId } from "mongodb";
import { SCENARIO_TEMPLATES } from "@qa/catalog";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection, type Doc } from "./fakeMongo.js";
import {
  DEFAULT_PROJECT_NAME,
  LEGACY_MARACUYA_PROJECT_NAME,
  activeProjectStamp,
  dedupeDefaultProjects,
  ensureDefaultProject,
  resolveProjectScope,
} from "../store/projects.js";
import { gatewayTargetFromActiveProject } from "../vault/gatewayTarget.js";

/**
 * FakeCollection с эмуляцией partial-unique индекса `{isDefault:1}` (см.
 * mongo.ts connect()): вставка ВТОРОГО документа с `isDefault:true` бросает
 * ошибку `code:11000` — как реальный Mongo-драйвер при нарушении
 * unique-индекса. Нужна для теста гонки параллельных ensureDefaultProject
 * (см. код-ревью FIX1c).
 */
class UniqueDefaultProjectsCollection extends FakeCollection {
  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    if (doc.isDefault === true && this.docs.some((d) => d.isDefault === true)) {
      throw Object.assign(
        new Error(
          "E11000 duplicate key error collection: qa_db.projects index: isDefault_1 dup key",
        ),
        { code: 11000 },
      );
    }
    return super.insertOne(doc);
  }
}

/**
 * FakeCollection-стаб: ПЕРВЫЙ insertOne бросает duplicate key и ПОПУТНО
 * «проявляет» чужой (уже вставленный конкурентом) дефолт-документ в
 * коллекции — детерминированная модель проигрыша гонки на партиал-уникальном
 * индексе, без завязки на тайминг Promise.all (см. код-ревью FIX1c).
 */
class ConflictingFirstInsertCollection extends FakeCollection {
  private triggered = false;
  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    if (!this.triggered) {
      this.triggered = true;
      this.docs.push({
        _id: new ObjectId(),
        name: DEFAULT_PROJECT_NAME,
        createdAt: new Date(0),
        targets: [],
        isDefault: true,
      });
      throw Object.assign(
        new Error(
          "E11000 duplicate key error collection: qa_db.projects index: isDefault_1 dup key",
        ),
        { code: 11000 },
      );
    }
    return super.insertOne(doc);
  }
}

/**
 * FakeCollection чей `findOne` симулирует РЕАЛЬНУЮ ошибку драйвера Mongo
 * (НЕ duplicate key, НЕ «нет коллекции») — для теста FIX3: такие ошибки не
 * должны гаситься в null/{}.
 */
class FlakyFindOneCollection extends FakeCollection {
  async findOne(): Promise<Doc | null> {
    throw new Error("connection reset by peer (эмуляция сбоя драйвера)");
  }
}

function makeStore(): {
  store: Store;
  projects: FakeCollection;
  settings: FakeCollection;
  customScenarios: FakeCollection;
  runs: FakeCollection;
  scenarioGroups: FakeCollection;
} {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const customScenarios = new FakeCollection();
  const runs = new FakeCollection();
  const scenarioGroups = new FakeCollection();
  const store = {
    projects,
    settings,
    customScenarios,
    runs,
    scenarioGroups,
    overrides: new FakeCollection(),
  } as unknown as Store;
  return { store, projects, settings, customScenarios, runs, scenarioGroups };
}

async function startApi(
  store: Store,
  catalogPath = "/nonexistent/catalog.json",
  runner: Runner = {} as unknown as Runner,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(
    "/api/v1/qa",
    apiRouter({
      store,
      runner,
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

// ── Сид нейтрального дефолтного проекта ─────────────────────────────────────

test("ensureDefaultProject: на чистой БД сеет нейтральный проект без цели и product pack, идемпотентно", async () => {
  const { store, projects, settings } = makeStore();
  const project = await ensureDefaultProject(store);
  assert.equal(project.name, DEFAULT_PROJECT_NAME);
  assert.equal(project.isDefault, true);
  assert.deepEqual(project.targets, []);
  assert.equal(project.activeTargetId, undefined);
  assert.deepEqual(project.packRefs, [{ id: "generic-web", version: "1" }]);
  assert.equal(projects.docs.length, 1);

  const again = await ensureDefaultProject(store);
  assert.equal(String(again._id), String(project._id));
  assert.equal(projects.docs.length, 1); // не плодит второй проект

  const active = await settings.findOne({ _id: "active" });
  assert.equal(active?.projectId, String(project._id));
});

test("ensureDefaultProject: старый default Maracuya становится обычным, а legacy-данные закрепляются за ним", async () => {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const scoped = Object.fromEntries(
    [
      "runs",
      "overrides",
      "vaultAccounts",
      "vaultSessions",
      "knownIssues",
      "customScenarios",
      "testAssets",
      "schedules",
      "visualBaselines",
      "catalogGroups",
      "scenarioGroups",
      "browserProfiles",
      "aiAgentSessions",
      "llmConnections",
      "llmPolicies",
    ].map((name) => [name, new FakeCollection()]),
  ) as Record<string, FakeCollection>;
  const store = { projects, settings, ...scoped } as unknown as Store;
  const legacyId = new ObjectId();
  projects.docs.push({
    _id: legacyId,
    name: LEGACY_MARACUYA_PROJECT_NAME,
    createdAt: new Date("2026-01-01"),
    targets: [
      {
        id: "dev-target",
        name: "dev",
        env: "dev",
        webUrl: "https://chat.maracuya.dev",
        apiUrl: "https://api.maracuya.dev/gateway/api/v1",
      },
    ],
    activeTargetId: "dev-target",
    packRefs: [{ id: "maracuya", version: "old-pack" }],
    isDefault: true,
  });
  settings.docs.push({
    _id: "active" as never,
    projectId: String(legacyId),
  });
  for (const [name, collection] of Object.entries(scoped)) {
    if (name === "llmConnections" || name === "llmPolicies") {
      collection.docs.push({ _id: new ObjectId(), scope: "project" });
      collection.docs.push({ _id: new ObjectId(), scope: "platform" });
    } else {
      collection.docs.push({ _id: new ObjectId(), marker: name });
    }
  }

  const neutral = await ensureDefaultProject(store);
  assert.equal(neutral.name, DEFAULT_PROJECT_NAME);
  assert.equal(neutral.isDefault, true);
  assert.deepEqual(neutral.targets, []);
  assert.deepEqual(neutral.packRefs, [{ id: "generic-web", version: "1" }]);

  const migratedLegacy = projects.docs.find(
    (doc) => String(doc._id) === String(legacyId),
  )!;
  assert.equal(migratedLegacy.isDefault, undefined);
  assert.equal(migratedLegacy.activeTargetId, "dev-target");
  assert.equal(
    (migratedLegacy.targets as Array<{ id: string }>)[0]?.id,
    "dev-target",
  );
  assert.ok(
    (migratedLegacy.packRefs as Array<{ id: string }>).some(
      (ref) => ref.id === "maracuya",
    ),
  );
  assert.equal(
    (migratedLegacy.packRefs as Array<{ id: string; version: string }>).find(
      (ref) => ref.id === "maracuya",
    )?.version,
    "old-pack",
  );
  assert.equal(settings.docs[0]?.projectId, String(legacyId));

  for (const [name, collection] of Object.entries(scoped)) {
    const docs = collection.docs;
    if (name === "llmConnections" || name === "llmPolicies") {
      assert.equal(docs[0]?.projectId, String(legacyId), name);
      assert.equal(docs[1]?.projectId, undefined, name);
    } else {
      assert.equal(docs[0]?.projectId, String(legacyId), name);
    }
  }

  const again = await ensureDefaultProject(store);
  assert.equal(String(again._id), String(neutral._id));
  assert.equal(projects.docs.length, 2);
});

test("GET /projects: сеет дефолтный проект при первом обращении, если проектов ещё нет", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const { status, json } = await req(`${api.url}/api/v1/qa/projects`, "GET");
    assert.equal(status, 200);
    const list = json.projects as { name: string; isDefault?: boolean }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, DEFAULT_PROJECT_NAME);
    assert.equal(list[0]?.isDefault, true);
  } finally {
    await api.close();
  }
});

// ── Гонка сида дефолтного проекта (код-ревью FIX1, HIGH) ────────────────────

test("ensureDefaultProject: 2 «параллельных» вызова (Promise.all) на пустой БД → в итоге РОВНО один дефолт, оба вызова сходятся на нём", async () => {
  const projects = new UniqueDefaultProjectsCollection();
  const settings = new FakeCollection();
  const store = { projects, settings } as unknown as Store;

  // Оба вызова стартуют «одновременно» (без await между ними) — как два
  // параллельных первых запроса панели к ensureDefaultProject.
  const [a, b] = await Promise.all([
    ensureDefaultProject(store),
    ensureDefaultProject(store),
  ]);

  assert.equal(projects.docs.length, 1); // второй дефолт НЕ расплодился
  assert.equal(a.isDefault, true);
  assert.equal(String(a._id), String(b._id)); // оба вызова вернули ОДИН и тот же проект

  // Инвариант держится и при третьем (уже не «первом») вызове.
  const c = await ensureDefaultProject(store);
  assert.equal(String(c._id), String(a._id));
  assert.equal(projects.docs.length, 1);
});

test("ensureDefaultProject: insertOne ловит duplicate key (проигрыш гонки на партиал-уникальном индексе) — не падает, отдаёт уже вставленный дефолт", async () => {
  const projects = new ConflictingFirstInsertCollection();
  const settings = new FakeCollection();
  const store = { projects, settings } as unknown as Store;

  const result = await ensureDefaultProject(store);

  assert.equal(projects.docs.length, 1); // наша попытка insertOne НЕ создала второй документ
  assert.equal(result.isDefault, true);
  assert.equal(result.name, DEFAULT_PROJECT_NAME);

  // Повторный вызов — идемпотентно отдаёт тот же (уже существующий) дефолт.
  const again = await ensureDefaultProject(store);
  assert.equal(String(again._id), String(result._id));
  assert.equal(projects.docs.length, 1);
});

// ── Дедуп-миграция дублей isDefault (код-ревью FIX1, HIGH) ──────────────────

test("dedupeDefaultProjects: на БД с 1 дефолтом — no-op, возвращает 0, ничего не меняет", async () => {
  const { store, projects } = makeStore();
  await ensureDefaultProject(store);
  const before = JSON.stringify(projects.docs);

  const deduped = await dedupeDefaultProjects(store);

  assert.equal(deduped, 0);
  assert.equal(JSON.stringify(projects.docs), before);
});

test("dedupeDefaultProjects: 0 дефолтов — no-op, возвращает 0", async () => {
  const { store } = makeStore();
  assert.equal(await dedupeDefaultProjects(store), 0);
});

test("dedupeDefaultProjects: >1 isDefault — settings.active указывает на один из дублей → он побеждает, у остальных снят isDefault", async () => {
  const { store, projects, settings } = makeStore();
  const idOld = new ObjectId();
  const idNew = new ObjectId();
  projects.docs.push({
    _id: idOld,
    name: "старый-дубль",
    createdAt: new Date("2026-01-01"),
    targets: [],
    isDefault: true,
  });
  projects.docs.push({
    _id: idNew,
    name: "новый-дубль",
    createdAt: new Date("2026-06-01"),
    targets: [],
    isDefault: true,
  });
  // Активная настройка указывает на НЕ самый ранний дубль — он всё равно
  // должен победить (пин по settings.active приоритетнее createdAt).
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(idNew) } },
    { upsert: true },
  );

  const deduped = await dedupeDefaultProjects(store);
  assert.equal(deduped, 1);

  const stillDefault = projects.docs.filter((p) => p.isDefault === true);
  assert.equal(stillDefault.length, 1);
  assert.equal(String(stillDefault[0]?._id), String(idNew));
  const loser = projects.docs.find((p) => String(p._id) === String(idOld));
  assert.equal(loser?.isDefault, undefined); // флаг снят ($unset)
});

test("dedupeDefaultProjects: >1 isDefault БЕЗ settings.active среди дублей — побеждает самый ранний по createdAt", async () => {
  const { store, projects } = makeStore();
  const idEarly = new ObjectId();
  const idLate = new ObjectId();
  projects.docs.push({
    _id: idLate,
    name: "поздний-дубль",
    createdAt: new Date("2026-06-01"),
    targets: [],
    isDefault: true,
  });
  projects.docs.push({
    _id: idEarly,
    name: "ранний-дубль",
    createdAt: new Date("2026-01-01"),
    targets: [],
    isDefault: true,
  });
  // settings.active не задан вовсе.

  const deduped = await dedupeDefaultProjects(store);
  assert.equal(deduped, 1);
  const stillDefault = projects.docs.filter((p) => p.isDefault === true);
  assert.equal(stillDefault.length, 1);
  assert.equal(String(stillDefault[0]?._id), String(idEarly));
});

// ── CRUD /projects ───────────────────────────────────────────────────────────

test("POST /projects: пустое имя → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "   ",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("POST /projects: создаёт чистый generic-проект без Maracuya-шаблонов", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Другая платформа",
      note: "не maracuya",
    });
    assert.equal(created.status, 201);
    const project = created.json.project as {
      _id: string;
      name: string;
      targets: unknown[];
      isDefault?: boolean;
    };
    assert.equal(project.name, "Другая платформа");
    assert.deepEqual(project.targets, []);
    assert.equal(project.isDefault, undefined);

    assert.equal(customScenarios.docs.length, 0);

    // Дефолтный проект тоже гарантированно посеян (до создания доп. проекта).
    const list = await req(`${api.url}/api/v1/qa/projects`, "GET");
    assert.equal((list.json.projects as unknown[]).length, 2);
  } finally {
    await api.close();
  }
});

test("PUT /projects/:id: правит имя и заметку", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Исходное",
    });
    const id = (created.json.project as { _id: string })._id;
    const upd = await req(`${api.url}/api/v1/qa/projects/${id}`, "PUT", {
      name: "Переименовано",
      note: "заметка",
    });
    assert.equal(upd.status, 200);
    const project = upd.json.project as { name: string; note?: string };
    assert.equal(project.name, "Переименовано");
    assert.equal(project.note, "заметка");
  } finally {
    await api.close();
  }
});

test("PUT /projects/:id: несуществующий id → 404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(
      `${api.url}/api/v1/qa/projects/${new ObjectId().toHexString()}`,
      "PUT",
      { name: "X" },
    );
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

test("DELETE /projects/:id: нельзя удалить дефолтный проект → 409", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const list = await req(`${api.url}/api/v1/qa/projects`, "GET"); // сеет дефолт
    const def = (list.json.projects as { _id: string }[])[0]!;
    const res = await req(`${api.url}/api/v1/qa/projects/${def._id}`, "DELETE");
    assert.equal(res.status, 409);
  } finally {
    await api.close();
  }
});

test("DELETE /projects/:id: нельзя удалить последний проект (даже не-дефолтный) → 409", async () => {
  const { store, projects } = makeStore();
  const id = new ObjectId();
  // Единственный проект в сторе, без isDefault (гипотетические данные) —
  // «последний» защищает вне зависимости от флага isDefault.
  projects.docs.push({
    _id: id,
    name: "Одинокий",
    createdAt: new Date(),
    targets: [],
  });
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/projects/${id}`, "DELETE");
    assert.equal(res.status, 409);
  } finally {
    await api.close();
  }
});

test("DELETE /projects/:id: не-дефолтный доп. проект удаляется нормально (200)", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Временный",
    });
    const id = (created.json.project as { _id: string })._id;
    const res = await req(`${api.url}/api/v1/qa/projects/${id}`, "DELETE");
    assert.equal(res.status, 200);
    const list = await req(`${api.url}/api/v1/qa/projects`, "GET");
    assert.equal((list.json.projects as unknown[]).length, 1); // остался только дефолт
  } finally {
    await api.close();
  }
});

// ── Профили целей (add/activate target) ─────────────────────────────────────

test("POST /projects/:id/targets: без обязательных полей → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "P",
    });
    const id = (created.json.project as { _id: string })._id;
    const res = await req(
      `${api.url}/api/v1/qa/projects/${id}/targets`,
      "POST",
      {
        name: "Только имя",
      },
    );
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("POST /projects/:id/targets: добавляет цель (первая — активна автоматически), апдейт по id", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "P1",
    });
    const projectId = (created.json.project as { _id: string })._id;

    const t1 = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets`,
      "POST",
      {
        name: "Стейджинг",
        env: "staging",
        webUrl: "https://web.example",
        apiUrl: "https://api.example/gateway/api/v1",
      },
    );
    assert.equal(t1.status, 201);
    const target1 = t1.json.target as { id: string };
    const proj1 = t1.json.project as { activeTargetId?: string };
    assert.equal(proj1.activeTargetId, target1.id); // первая цель — активна автоматически

    // Обновление на месте (тем же id) — 200, не плодит вторую цель.
    const t2 = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets`,
      "POST",
      {
        id: target1.id,
        name: "Стейджинг2",
        env: "staging",
        webUrl: "https://web2.example",
        apiUrl: "https://api2.example/gateway/api/v1",
      },
    );
    assert.equal(t2.status, 200);
    const proj2 = t2.json.project as {
      targets: { id: string; name: string }[];
    };
    assert.equal(proj2.targets.length, 1);
    assert.equal(proj2.targets[0]?.id, target1.id);
    assert.equal(proj2.targets[0]?.name, "Стейджинг2");
  } finally {
    await api.close();
  }
});

test("targets: activate/delete + POST /projects/:id/activate + GET /projects/active", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "P2",
    });
    const projectId = (created.json.project as { _id: string })._id;
    const tA = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets`,
      "POST",
      {
        name: "A",
        env: "dev",
        webUrl: "https://a",
        apiUrl: "https://a/api/v1",
      },
    );
    const targetA = (tA.json.target as { id: string }).id;
    const tB = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets`,
      "POST",
      {
        name: "B",
        env: "prod",
        webUrl: "https://b",
        apiUrl: "https://b/api/v1",
      },
    );
    const targetB = (tB.json.target as { id: string }).id;

    // Явная активация цели B.
    const act = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/${targetB}/activate`,
      "POST",
    );
    assert.equal(act.status, 200);
    assert.equal(
      (act.json.project as { activeTargetId?: string }).activeTargetId,
      targetB,
    );

    // Активация ПРОЕКТА целиком.
    const actProj = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/activate`,
      "POST",
    );
    assert.equal(actProj.status, 200);

    const active = await req(`${api.url}/api/v1/qa/projects/active`, "GET");
    assert.equal((active.json.project as { _id: string })._id, projectId);
    assert.equal((active.json.target as { id: string }).id, targetB);

    // Удаление АКТИВНОЙ цели B → активной становится оставшаяся A.
    const del = await req(
      `${api.url}/api/v1/qa/projects/${projectId}/targets/${targetB}`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(
      (del.json.project as { activeTargetId?: string }).activeTargetId,
      targetA,
    );
  } finally {
    await api.close();
  }
});

// ── gatewayTarget из активного проекта (де-хардкод) ──────────────────────────

test("gatewayTargetFromActiveProject: пустой нейтральный проект не использует продуктовые fallback URL", async () => {
  const { store } = makeStore();
  await ensureDefaultProject(store);
  const dev = await gatewayTargetFromActiveProject(store, "dev");
  assert.equal(dev, null);
});

test("gatewayTargetFromActiveProject: env есть в целях активного проекта — источник ИМЕННО проект, не BUILTIN", async () => {
  const { store, projects, settings } = makeStore();
  const id = new ObjectId();
  projects.docs.push({
    _id: id,
    name: "Прочее",
    createdAt: new Date(),
    targets: [
      {
        id: "t1",
        name: "X",
        env: "staging",
        webUrl: "https://s.example",
        apiUrl: "https://s.example/api/v1",
      },
    ],
    activeTargetId: "t1",
  });
  await settings.updateOne(
    { _id: "active" },
    { $set: { projectId: String(id) } },
    { upsert: true },
  );

  // "staging" — есть в целях активного проекта (не в BUILTIN вовсе).
  const staging = await gatewayTargetFromActiveProject(store, "staging", {});
  assert.deepEqual(staging, {
    apiUrl: "https://s.example/api/v1",
    webUrl: "https://s.example",
  });

  // Missing target never falls back to another product.
  const prodFallback = await gatewayTargetFromActiveProject(store, "prod", {});
  assert.equal(prodFallback, null);

  // Ни в проекте, ни в BUILTIN, ни в env-оверрайде — null.
  const none = await gatewayTargetFromActiveProject(store, "qa-custom", {});
  assert.equal(none, null);
});

test("gatewayTargetFromActiveProject: неполный стор (нет коллекций projects/settings) → тихий фолбэк на BUILTIN", async () => {
  const bareStore = {} as unknown as Store;
  const dev = await gatewayTargetFromActiveProject(bareStore, "dev", {});
  assert.deepEqual(dev, {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  });
  const unknown = await gatewayTargetFromActiveProject(bareStore, "nope", {});
  assert.equal(unknown, null);
});

// ── Скоуп LIST-эндпоинтов по активному проекту ──────────────────────────────

test("GET /runs: скоуп по активному проекту — прогоны без projectId видны под ДЕФОЛТНЫМ, чужие скрыты", async () => {
  const { store, runs } = makeStore();
  const def = await ensureDefaultProject(store); // дефолт — активный
  runs.docs.push({
    _id: new ObjectId(),
    seq: 1,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "passed",
    createdAt: new Date(),
  }); // легаси, без projectId
  runs.docs.push({
    _id: new ObjectId(),
    seq: 2,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "passed",
    createdAt: new Date(),
    projectId: new ObjectId().toHexString(), // чужой проект
  });
  runs.docs.push({
    _id: new ObjectId(),
    seq: 3,
    suite: "daily",
    env: "dev",
    platforms: "",
    trigger: { type: "api" },
    status: "passed",
    createdAt: new Date(),
    projectId: String(def._id), // явно дефолтный
  });

  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/runs`, "GET");
    const seqs = (res.json.runs as { seq: number }[]).map((r) => r.seq).sort();
    assert.deepEqual(seqs, [1, 3]);
  } finally {
    await api.close();
  }
});

test("POST /custom-scenarios: штампует projectId активного проекта; GET и /catalog скоупят по нему", async () => {
  const { store } = makeStore();
  const dir = await mkdtemp(join(tmpdir(), "qa-projects-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(catalogPath, JSON.stringify({ scenarios: [] }), "utf8");
  const api = await startApi(store, catalogPath);
  try {
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Доп",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");

    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Мой тест",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    assert.equal(created.status, 201);
    assert.equal(
      (created.json.scenario as { projectId?: string }).projectId,
      projectId,
    );

    // Generic-проект стартует пустым: виден только созданный пользователем тест.
    const list = await req(`${api.url}/api/v1/qa/custom-scenarios`, "GET");
    assert.equal((list.json.scenarios as unknown[]).length, 1);
    const catalog = await req(`${api.url}/api/v1/qa/catalog`, "GET");
    assert.equal((catalog.json.scenarios as unknown[]).length, 1);

    // Переключаемся на дефолтный проект — сценарии "Доп" скрыты (не легаси).
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");
    const list2 = await req(`${api.url}/api/v1/qa/custom-scenarios`, "GET");
    assert.equal((list2.json.scenarios as unknown[]).length, 0);
  } finally {
    await api.close();
  }
});

test("scenario-groups (/groups): штампует активным проектом и скоупит список", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    // custom-сценарий под ДЕФОЛТНЫМ проектом (активен по умолчанию).
    const scen = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "T",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const scenarioId = (scen.json.scenario as { id: string }).id;

    const grp = await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke-1",
      title: "Смоук",
      scenarioIds: [scenarioId],
    });
    assert.equal(grp.status, 201);

    const list = await req(`${api.url}/api/v1/qa/groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    // Создаём и активируем ДРУГОЙ проект — набор дефолтного больше не виден.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");

    const list2 = await req(`${api.url}/api/v1/qa/groups`, "GET");
    assert.equal((list2.json.groups as unknown[]).length, 0);
  } finally {
    await api.close();
  }
});

// ── scenario-groups: per-проектная изоляция (код-ревью FIX4) ────────────────
// Раньше {name} был ГЛОБАЛЬНО уникальным индексом, а PUT/DELETE/overrides/run
// искали набор по name БЕЗ скоупа проекта — два РАЗНЫХ проекта не могли
// завести набор с одинаковым слагом (ложный 409), а PUT/DELETE рисковали
// задеть одноимённый набор ЧУЖОГО проекта. Компаунд-уникальность
// (name, projectId, см. mongo.ts) + скоуп резолва (см. scenarioGroups.ts) это
// чинят — ниже проверяем оба направления.

test("scenario-groups: одинаковый name в РАЗНЫХ проектах — оба создаются, БЕЗ ложного 409", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const g1 = await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Смоук (дефолт)",
      scenarioIds: ["custom.a"],
    });
    assert.equal(g1.status, 201);

    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");

    // Тот же name, но теперь активен ДРУГОЙ проект — раньше был бы 409.
    const g2 = await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Смоук (иное)",
      scenarioIds: ["custom.b"],
    });
    assert.equal(g2.status, 201);
  } finally {
    await api.close();
  }
});

test("scenario-groups: PUT/DELETE резолвят набор ТОЛЬКО в активном проекте — одноимённый набор чужого проекта не задет", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    // Дефолтный проект (активен по умолчанию) — свой "smoke".
    await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Дефолт-версия",
      scenarioIds: ["custom.a"],
    });

    // Другой проект — тоже "smoke", другое содержимое.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Иное-версия",
      scenarioIds: ["custom.b", "custom.c"],
    });

    // Возвращаемся на дефолтный проект и правим "smoke" ТАМ.
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");

    const upd = await req(`${api.url}/api/v1/qa/groups/smoke`, "PUT", {
      title: "Дефолт-переименовано",
      scenarioIds: ["custom.a"],
    });
    assert.equal(upd.status, 200);
    assert.equal(
      (upd.json.group as { title: string }).title,
      "Дефолт-переименовано",
    );

    // Набор "Иное" проекта НЕ должен был измениться.
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    const otherList = await req(`${api.url}/api/v1/qa/groups`, "GET");
    const otherGroups = otherList.json.groups as { title: string }[];
    assert.equal(otherGroups.length, 1);
    assert.equal(otherGroups[0]?.title, "Иное-версия");

    // Удаляем "smoke" под ДЕФОЛТНЫМ проектом — версия "Иное" не должна пострадать.
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");
    const del = await req(`${api.url}/api/v1/qa/groups/smoke`, "DELETE");
    assert.equal(del.status, 200);
    const defList = await req(`${api.url}/api/v1/qa/groups`, "GET");
    assert.equal((defList.json.groups as unknown[]).length, 0);

    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    const otherListAfter = await req(`${api.url}/api/v1/qa/groups`, "GET");
    assert.equal(
      (otherListAfter.json.groups as unknown[]).length,
      1,
      "набор чужого проекта НЕ должен был удалиться",
    );
  } finally {
    await api.close();
  }
});

test("scenario-groups: PUT/DELETE/overrides НЕСУЩЕСТВУЮЩЕГО в активном проекте набора (но существующего в другом) → 404, не чужой набор", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    // Набор "smoke" заводим ТОЛЬКО в другом (не дефолтном) проекте.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Иное-версия",
      scenarioIds: ["custom.a"],
    });

    // Переключаемся на ДЕФОЛТНЫЙ проект — там "smoke" нет вовсе.
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");

    const upd = await req(`${api.url}/api/v1/qa/groups/smoke`, "PUT", {
      title: "X",
      scenarioIds: ["custom.a"],
    });
    assert.equal(upd.status, 404);
    const del = await req(`${api.url}/api/v1/qa/groups/smoke`, "DELETE");
    assert.equal(del.status, 404);
    const ov = await req(`${api.url}/api/v1/qa/groups/smoke/overrides`, "PUT", {
      overrides: {},
    });
    assert.equal(ov.status, 404);

    // Набор "Иное" проекта пережил все попытки резолва по имени из дефолтного.
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    const otherList = await req(`${api.url}/api/v1/qa/groups`, "GET");
    assert.equal((otherList.json.groups as unknown[]).length, 1);
  } finally {
    await api.close();
  }
});

test("POST /groups/:name/run: резолвит набор ИМЕННО активного проекта — 404 для одноимённого набора чужого проекта, 201 с верным набором сценариев для своего", async () => {
  const { store } = makeStore();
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
  const api = await startApi(
    store,
    "/nonexistent/catalog.json",
    runner as Runner,
  );
  try {
    // Дефолтный проект: "smoke" из ОДНОГО сценария.
    await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Дефолт-версия",
      scenarioIds: ["custom.a"],
    });

    // Другой проект: "smoke" из ДВУХ сценариев.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");
    await req(`${api.url}/api/v1/qa/groups`, "POST", {
      name: "smoke",
      title: "Иное-версия",
      scenarioIds: ["custom.b", "custom.c"],
    });

    // Запуск под активным ("Иное") — должен взять ИМЕННО его 2 сценария.
    const run = await req(`${api.url}/api/v1/qa/groups/smoke/run`, "POST", {
      env: "staging",
    });
    assert.equal(run.status, 201);
    assert.equal(calls.length, 1);
    assert.deepEqual([...(calls[0]?.scenarios as string[])].sort(), [
      "custom.b",
      "custom.c",
    ]);

    // Переключаемся на ДЕФОЛТНЫЙ — запуск того же имени берёт ЕГО набор (1 сценарий).
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");
    const run2 = await req(`${api.url}/api/v1/qa/groups/smoke/run`, "POST", {
      env: "staging",
    });
    assert.equal(run2.status, 201);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]?.scenarios, ["custom.a"]);
  } finally {
    await api.close();
  }
});

// ── custom-scenarios: изоляция по :id + copy-to-project (задача #18/#33) ────
// GET/PUT/DELETE /custom-scenarios/:id раньше резолвили ТОЛЬКО по id (без
// скоупа проекта) — id (`custom.<slug>`) глобально уникален, поэтому коллизий
// имени не было, но зная чужой id можно было прочитать/изменить/архивировать
// сценарий ЧУЖОГО проекта. Ниже — обе стороны: изоляция резолва по id, и
// copy-to-project (явное разрешённое копирование поверх изоляции).

test("custom-scenarios: GET/PUT/DELETE по :id резолвят ТОЛЬКО в активном проекте — сценарий чужого проекта не виден/не редактируется/не удаляется", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    // Дефолтный проект (активен по умолчанию) — свой сценарий.
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Дефолт-тест",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;

    // Заводим и активируем ДРУГОЙ проект.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const projectId = (createdProject.json.project as { _id: string })._id;
    await req(`${api.url}/api/v1/qa/projects/${projectId}/activate`, "POST");

    // Под "Иное" сценарий дефолтного проекта не резолвится по id вовсе.
    const getOther = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      "GET",
    );
    assert.equal(getOther.status, 404);
    const putOther = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      "PUT",
      { title: "Хак", steps: [{ type: "open_page", path: "/chat" }] },
    );
    assert.equal(putOther.status, 404);
    const delOther = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      "DELETE",
    );
    assert.equal(delOther.status, 404);

    // Возврат на дефолтный проект — сценарий на месте, читается и НЕ архивирован
    // (попытки PUT/DELETE из "Иное" его не задели).
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");

    const getDef = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${id}`,
      "GET",
    );
    assert.equal(getDef.status, 200);
    const scenario = getDef.json.scenario as {
      title: string;
      archived: boolean;
    };
    assert.equal(scenario.title, "Дефолт-тест");
    assert.equal(scenario.archived, false);
  } finally {
    await api.close();
  }
});

test("POST /custom-scenarios/:id/copy: дублирует сценарий в другой проект (НОВЫЙ id, version=1); невалидный/несуществующий toProjectId → 400/404", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Исходник",
      description: "Описание исходника",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const srcId = (created.json.scenario as { id: string }).id;

    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Целевой",
    });
    const targetProjectId = (createdProject.json.project as { _id: string })
      ._id;

    // toProjectId отсутствует → 400.
    const noBody = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${srcId}/copy`,
      "POST",
      {},
    );
    assert.equal(noBody.status, 400);

    // toProjectId невалидного формата → 400.
    const badId = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${srcId}/copy`,
      "POST",
      { toProjectId: "not-an-id" },
    );
    assert.equal(badId.status, 400);

    // Валидный формат, но несуществующий проект → 404.
    const missing = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${srcId}/copy`,
      "POST",
      { toProjectId: new ObjectId().toHexString() },
    );
    assert.equal(missing.status, 404);

    // Успешное копирование.
    const res = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${srcId}/copy`,
      "POST",
      { toProjectId: targetProjectId },
    );
    assert.equal(res.status, 201);
    const copy = res.json.scenario as {
      id: string;
      title: string;
      description?: string;
      version: number;
      archived: boolean;
      projectId?: string;
    };
    assert.notEqual(
      copy.id,
      srcId,
      "копия получает НОВЫЙ id (id глобально уникален)",
    );
    assert.equal(copy.title, "Исходник");
    assert.equal(copy.description, "Описание исходника");
    assert.equal(copy.version, 1);
    assert.equal(copy.archived, false);
    assert.equal(copy.projectId, targetProjectId);

    // Исходник НЕ тронут (остался в дефолтном проекте с тем же id).
    const src = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${srcId}`,
      "GET",
    );
    assert.equal(src.status, 200);

    // Копия видна под ЦЕЛЕВЫМ проектом.
    await req(
      `${api.url}/api/v1/qa/projects/${targetProjectId}/activate`,
      "POST",
    );
    const list = await req(`${api.url}/api/v1/qa/custom-scenarios`, "GET");
    const ids = (list.json.scenarios as { id: string }[]).map((s) => s.id);
    assert.ok(ids.includes(copy.id));
  } finally {
    await api.close();
  }
});

test("POST /custom-scenarios/:id/copy: сценарий не в активном проекте (существует в другом) → 404, чужой не скопирован", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    // Сценарий заводим ТОЛЬКО в другом (не дефолтном) проекте.
    const createdProject = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Иное",
    });
    const otherProjectId = (createdProject.json.project as { _id: string })._id;
    await req(
      `${api.url}/api/v1/qa/projects/${otherProjectId}/activate`,
      "POST",
    );
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Чужой",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const id = (created.json.scenario as { id: string }).id;

    // Переключаемся на дефолтный проект — там его нет.
    const projList = await req(`${api.url}/api/v1/qa/projects`, "GET");
    const def = (
      projList.json.projects as { _id: string; isDefault?: boolean }[]
    ).find((p) => p.isDefault)!;
    await req(`${api.url}/api/v1/qa/projects/${def._id}/activate`, "POST");

    const res = await req(
      `${api.url}/api/v1/qa/custom-scenarios/${id}/copy`,
      "POST",
      { toProjectId: String(def._id) },
    );
    assert.equal(res.status, 404);
  } finally {
    await api.close();
  }
});

// ── Реальные ошибки Mongo НЕ глотаются (код-ревью FIX3, MEDIUM) ─────────────

test("resolveProjectScope/activeProjectStamp: неполный стор (нет коллекций projects/settings) — по-прежнему no-op, БЕЗ ошибки", async () => {
  const bareStore = {} as unknown as Store;
  assert.equal(await resolveProjectScope(bareStore), null);
  assert.deepEqual(await activeProjectStamp(bareStore), {});
});

test("resolveProjectScope: реальная ошибка Mongo (стор ПОДДЕРЖИВАЕТ проекты, ошибка НЕ про «нет коллекций») пробрасывается, а не гасится в null", async () => {
  const store = {
    projects: new FlakyFindOneCollection(),
    settings: new FakeCollection(),
  } as unknown as Store;
  await assert.rejects(() => resolveProjectScope(store), /connection reset/);
});

test("activeProjectStamp: реальная ошибка Mongo пробрасывается, а не гасится в {}", async () => {
  const store = {
    projects: new FlakyFindOneCollection(),
    settings: new FakeCollection(),
  } as unknown as Store;
  await assert.rejects(() => activeProjectStamp(store), /connection reset/);
});

test("target edits preserve safety classification and trusted origins unless explicitly changed", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const project = await req(`${api.url}/api/v1/qa/projects`, "POST", {
      name: "Safety fixture",
    });
    const id = (project.json.project as { _id: string })._id;
    const endpoint = `${api.url}/api/v1/qa/projects/${id}/targets`;
    const target = {
      name: "Production",
      env: "prod",
      webUrl: "https://example.test",
    };
    const created = await req(endpoint, "POST", {
      ...target,
      allowedOrigins: ["https://sso.example.test"],
    });
    assert.equal(created.status, 201);
    assert.equal(
      (created.json.target as { riskClass: string }).riskClass,
      "live",
    );
    const targetId = (created.json.target as { id: string }).id;
    const edited = await req(endpoint, "POST", {
      ...target,
      id: targetId,
      name: "Renamed",
    });
    assert.equal(edited.status, 200);
    assert.equal(
      (edited.json.target as { riskClass: string }).riskClass,
      "live",
    );
    assert.deepEqual(
      (edited.json.target as { allowedOrigins: string[] }).allowedOrigins,
      ["https://sso.example.test"],
    );
    assert.equal(
      (
        await req(endpoint, "POST", {
          ...target,
          id: targetId,
          riskClass: "sfae",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(endpoint, "POST", {
          ...target,
          id: targetId,
          allowedOrigins: "https://other.test",
        })
      ).status,
      400,
    );
    const explicit = await req(endpoint, "POST", {
      ...target,
      id: targetId,
      riskClass: "safe",
      allowedOrigins: [],
    });
    assert.equal(
      (explicit.json.target as { riskClass: string }).riskClass,
      "safe",
    );
    assert.equal(
      (explicit.json.target as { allowedOrigins?: string[] }).allowedOrigins,
      undefined,
    );
  } finally {
    await api.close();
  }
});

test("gateway probe resolution refuses ambiguous targets and propagates database errors", async () => {
  const { store, projects } = makeStore();
  const project = await ensureDefaultProject(store);
  const target = {
    id: "one",
    name: "Local",
    env: "local",
    webUrl: "https://example.test",
    apiUrl: "https://api.example.test",
  };
  await projects.updateOne(
    { _id: project._id },
    { $set: { targets: [target, { ...target, id: "two" }] } },
  );
  assert.equal(await gatewayTargetFromActiveProject(store, "local", {}), null);
  const broken = {
    projects: new FlakyFindOneCollection(),
    settings: new FakeCollection(),
  } as unknown as Store;
  await assert.rejects(
    () => gatewayTargetFromActiveProject(broken, "prod", {}),
    /connection reset/,
  );
});

test("project API normalizes legacy production risk for every target response without rewriting stored data", async () => {
  const { store, projects } = makeStore();
  const project = await ensureDefaultProject(store);
  await projects.updateOne(
    { _id: project._id },
    {
      $set: {
        activeTargetId: "old-prod",
        targets: [
          {
            id: "old-prod",
            name: "Legacy",
            env: "prod",
            webUrl: "https://example.test",
          },
        ],
      },
    },
  );
  const api = await startApi(store);
  try {
    const active = await req(`${api.url}/api/v1/qa/projects/active`, "GET");
    assert.equal(
      (active.json.target as { riskClass: string }).riskClass,
      "live",
    );
    assert.equal(
      (active.json.project as { targets: { riskClass: string }[] }).targets[0]
        ?.riskClass,
      "live",
    );
    const listed = await req(`${api.url}/api/v1/qa/projects`, "GET");
    assert.equal(
      (listed.json.projects as { targets: { riskClass: string }[] }[])[0]
        ?.targets[0]?.riskClass,
      "live",
    );
    const persisted = await projects.findOne({ _id: project._id });
    assert.equal(
      (persisted?.targets as { riskClass?: string }[])[0]?.riskClass,
      undefined,
    );
  } finally {
    await api.close();
  }
});

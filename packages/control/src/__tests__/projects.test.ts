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
import { FakeCollection } from "./fakeMongo.js";
import {
  DEFAULT_PROJECT_NAME,
  ensureDefaultProject,
} from "../store/projects.js";
import { gatewayTargetFromActiveProject } from "../vault/gatewayTarget.js";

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
): Promise<{ url: string; close: () => Promise<void> }> {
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

// ── Сид дефолтного проекта ──────────────────────────────────────────────────

test("ensureDefaultProject: сеет «maracuya» с целями dev/prod/local, активная — dev, идемпотентно", async () => {
  const { store, projects, settings } = makeStore();
  const project = await ensureDefaultProject(store);
  assert.equal(project.name, DEFAULT_PROJECT_NAME);
  assert.equal(project.isDefault, true);
  assert.equal(project.targets.length, 3);
  assert.deepEqual(project.targets.map((t) => t.env).sort(), [
    "dev",
    "local",
    "prod",
  ]);
  const devTarget = project.targets.find((t) => t.env === "dev")!;
  assert.equal(project.activeTargetId, devTarget.id);
  assert.equal(projects.docs.length, 1);

  const again = await ensureDefaultProject(store);
  assert.equal(String(again._id), String(project._id));
  assert.equal(projects.docs.length, 1); // не плодит второй проект

  const active = await settings.findOne({ _id: "active" });
  assert.equal(active?.projectId, String(project._id));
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

test("POST /projects: создаёт НЕ-дефолтный проект и засеивает его шаблонами галереи", async () => {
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

    // Засеяно ВСЕЙ галереей заготовок, с projectId нового проекта.
    assert.equal(customScenarios.docs.length, SCENARIO_TEMPLATES.length);
    assert.ok(
      customScenarios.docs.every((d) => d.projectId === String(project._id)),
    );
    assert.ok(
      customScenarios.docs.every((d) => (d.id as string).startsWith("custom.")),
    );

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

test("gatewayTargetFromActiveProject: резолвит адреса стенда ИЗ данных активного (дефолтного) проекта", async () => {
  const { store } = makeStore();
  await ensureDefaultProject(store);
  const dev = await gatewayTargetFromActiveProject(store, "dev");
  assert.deepEqual(dev, {
    apiUrl: "https://api.maracuya.dev/gateway/api/v1",
    webUrl: "https://chat.maracuya.dev",
  });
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

  // "prod" — нет в целях активного проекта, но есть в BUILTIN → фолбэк.
  const prodFallback = await gatewayTargetFromActiveProject(store, "prod", {});
  assert.deepEqual(prodFallback, {
    apiUrl: "https://api.maracuya.ru/gateway/api/v1",
    webUrl: "https://chat.maracuya.ru",
  });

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

    // "Доп" активен: видны 24 шаблона (засеяны при создании проекта) + новый.
    const list = await req(`${api.url}/api/v1/qa/custom-scenarios`, "GET");
    assert.equal(
      (list.json.scenarios as unknown[]).length,
      SCENARIO_TEMPLATES.length + 1,
    );
    const catalog = await req(`${api.url}/api/v1/qa/catalog`, "GET");
    assert.equal(
      (catalog.json.scenarios as unknown[]).length,
      SCENARIO_TEMPLATES.length + 1,
    );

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

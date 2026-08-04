/** Юнит-тесты пользовательских папок каталога, move/copy/copy-builtin. */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { ObjectId } from "mongodb";
import { apiRouter } from "../http/api.js";
import type { Store } from "../store/mongo.js";
import { migrateLegacyCatalogGroupsToDefaultProject } from "../store/projects.js";
import type { Runner } from "../runner/runner.js";
import type { HitlBroker } from "../hitl/broker.js";
import type { Vault } from "../vault/vault.js";
import { LiveHub } from "../live/hub.js";
import { FakeCollection, type Doc } from "./fakeMongo.js";

function makeStore(): {
  store: Store;
  catalogGroups: FakeCollection;
  customScenarios: FakeCollection;
} {
  const catalogGroups = new FakeCollection();
  const customScenarios = new FakeCollection();
  const store = {
    catalogGroups,
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
  } as unknown as Store;
  return { store, catalogGroups, customScenarios };
}

interface ProjectScopeFixture {
  store: Store;
  catalogGroups: FakeCollection;
  customScenarios: FakeCollection;
  settings: FakeCollection;
  defaultProjectId: string;
  activeProjectId: string;
  foreignProjectId: string;
}

function projectDoc(
  _id: ObjectId,
  name: string,
  isDefault = false,
): Record<string, unknown> {
  return {
    _id,
    name,
    createdAt: new Date(),
    targets: [],
    packRefs: [{ id: "generic-web", version: "1" }],
    ...(isDefault ? { isDefault: true } : {}),
  };
}

function makeProjectScopeFixture(): ProjectScopeFixture {
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const catalogGroups = new FakeCollection();
  const customScenarios = new FakeCollection();
  const defaultId = new ObjectId();
  const activeId = new ObjectId();
  const foreignId = new ObjectId();
  const defaultProjectId = defaultId.toHexString();
  const activeProjectId = activeId.toHexString();
  const foreignProjectId = foreignId.toHexString();
  projects.docs.push(
    projectDoc(defaultId, "Default", true),
    projectDoc(activeId, "Active"),
    projectDoc(foreignId, "Foreign"),
  );
  settings.docs.push({
    _id: "active",
    projectId: activeProjectId,
  } as unknown as Doc);
  const store = {
    projects,
    settings,
    catalogGroups,
    customScenarios,
    overrides: new FakeCollection(),
    runs: new FakeCollection(),
  } as unknown as Store;
  return {
    store,
    catalogGroups,
    customScenarios,
    settings,
    defaultProjectId,
    activeProjectId,
    foreignProjectId,
  };
}

function customScenario(
  id: string,
  projectId: string,
): Record<string, unknown> {
  const now = new Date();
  return {
    _id: new ObjectId(),
    id,
    projectId,
    title: id,
    steps: [{ type: "open_page", path: "/" }],
    suites: ["custom"],
    envPolicy: { dev: "full", prod: "safe" },
    archived: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function activateProject(
  fixture: ProjectScopeFixture,
  projectId: string,
): void {
  fixture.settings.docs[0]!.projectId = projectId;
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

test("catalog-groups: CRUD + дубль имени → 409", async () => {
  const { store, catalogGroups } = makeStore();
  const api = await startApi(store);
  try {
    const c = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Мои чаты",
    });
    assert.equal(c.status, 201);
    const id = (c.json.group as { _id: string })._id;

    const dup = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Мои чаты",
    });
    assert.equal(dup.status, 409);

    const upd = await req(`${api.url}/api/v1/qa/catalog-groups/${id}`, "PUT", {
      name: "Переименовано",
    });
    assert.equal(upd.status, 200);
    assert.equal((upd.json.group as { name: string }).name, "Переименовано");

    const list = await req(`${api.url}/api/v1/qa/catalog-groups`, "GET");
    assert.equal((list.json.groups as unknown[]).length, 1);

    const del = await req(
      `${api.url}/api/v1/qa/catalog-groups/${id}`,
      "DELETE",
    );
    assert.equal(del.status, 200);
    assert.equal(catalogGroups.docs.length, 0);
  } finally {
    await api.close();
  }
});

test("catalog-groups: legacy folders migrate to default project without loss", async () => {
  const fixture = makeProjectScopeFixture();
  fixture.catalogGroups.docs.push({
    _id: new ObjectId(),
    name: "Старые проверки",
    createdAt: new Date(),
  });

  const migrated = await migrateLegacyCatalogGroupsToDefaultProject(
    fixture.store,
  );
  assert.equal(migrated, 1);
  assert.equal(
    fixture.catalogGroups.docs[0]!.projectId,
    fixture.defaultProjectId,
  );

  const api = await startApi(fixture.store);
  try {
    // Старые данные не появляются у не-дефолтного активного проекта.
    const activeList = await req(`${api.url}/api/v1/qa/catalog-groups`, "GET");
    assert.deepEqual(activeList.json.groups, []);

    activateProject(fixture, fixture.defaultProjectId);
    const defaultList = await req(`${api.url}/api/v1/qa/catalog-groups`, "GET");
    assert.deepEqual(
      (defaultList.json.groups as Array<{ name: string }>).map(
        (group) => group.name,
      ),
      ["Старые проверки"],
    );
  } finally {
    await api.close();
  }
});

test("catalog-groups: CRUD, move and copy never cross active project", async () => {
  const fixture = makeProjectScopeFixture();
  const ownGroupId = new ObjectId();
  const foreignGroupId = new ObjectId();
  fixture.catalogGroups.docs.push(
    {
      _id: ownGroupId,
      projectId: fixture.activeProjectId,
      name: "Shared",
      createdAt: new Date(),
    },
    {
      _id: foreignGroupId,
      projectId: fixture.foreignProjectId,
      name: "Foreign folder",
      createdAt: new Date(),
    },
  );
  fixture.customScenarios.docs.push(
    customScenario("custom.own", fixture.activeProjectId),
    customScenario("custom.foreign", fixture.foreignProjectId),
  );
  const api = await startApi(fixture.store);
  try {
    const list = await req(`${api.url}/api/v1/qa/catalog-groups`, "GET");
    assert.deepEqual(
      (list.json.groups as Array<{ name: string }>).map((group) => group.name),
      ["Shared"],
    );

    // Одинаковое имя занято только внутри текущего проекта.
    assert.equal(
      (
        await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
          name: "Shared",
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await req(
          `${api.url}/api/v1/qa/catalog-groups/${foreignGroupId.toHexString()}`,
          "PUT",
          { name: "Нельзя" },
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await req(
          `${api.url}/api/v1/qa/catalog-groups/${foreignGroupId.toHexString()}`,
          "DELETE",
        )
      ).status,
      404,
    );

    // Свой сценарий нельзя положить в папку чужого проекта.
    assert.equal(
      (
        await req(`${api.url}/api/v1/qa/catalog-groups/move`, "POST", {
          scenarioId: "custom.own",
          groupId: foreignGroupId.toHexString(),
        })
      ).status,
      404,
    );
    const moved = await req(
      `${api.url}/api/v1/qa/catalog-groups/move`,
      "POST",
      {
        scenarioId: "custom.own",
        groupId: ownGroupId.toHexString(),
      },
    );
    assert.equal(moved.status, 200);
    assert.deepEqual((moved.json.scenario as { suites: string[] }).suites, [
      "Shared",
    ]);

    // Чужой сценарий нельзя скопировать; своя копия получает текущий projectId.
    assert.equal(
      (
        await req(`${api.url}/api/v1/qa/catalog-groups/copy`, "POST", {
          scenarioId: "custom.foreign",
        })
      ).status,
      404,
    );
    const copy = await req(`${api.url}/api/v1/qa/catalog-groups/copy`, "POST", {
      scenarioId: "custom.own",
    });
    assert.equal(copy.status, 201);
    assert.equal(
      (copy.json.scenario as { projectId?: string }).projectId,
      fixture.activeProjectId,
    );

    // Переключаемся на другой проект: там то же название теперь разрешено.
    activateProject(fixture, fixture.foreignProjectId);
    const sameNameInOtherProject = await req(
      `${api.url}/api/v1/qa/catalog-groups`,
      "POST",
      { name: "Shared" },
    );
    assert.equal(sameNameInOtherProject.status, 201);
    assert.equal(
      (sameNameInOtherProject.json.group as { projectId?: string }).projectId,
      fixture.foreignProjectId,
    );
  } finally {
    await api.close();
  }
});

test("catalog-groups/move: перекладывает custom-сценарий в группу и обратно", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Тест",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const scenarioId = (created.json.scenario as { id: string }).id;

    const grp = await req(`${api.url}/api/v1/qa/catalog-groups`, "POST", {
      name: "Папка",
    });
    const groupId = (grp.json.group as { _id: string })._id;

    const moved = await req(
      `${api.url}/api/v1/qa/catalog-groups/move`,
      "POST",
      {
        scenarioId,
        groupId,
      },
    );
    assert.equal(moved.status, 200);
    assert.deepEqual((moved.json.scenario as { suites: string[] }).suites, [
      "Папка",
    ]);

    // По groupName (свободная группа).
    const byName = await req(
      `${api.url}/api/v1/qa/catalog-groups/move`,
      "POST",
      { scenarioId, groupName: "Свободная" },
    );
    assert.deepEqual((byName.json.scenario as { suites: string[] }).suites, [
      "Свободная",
    ]);

    // null → возврат в дефолтную папку custom.
    const back = await req(`${api.url}/api/v1/qa/catalog-groups/move`, "POST", {
      scenarioId,
      groupId: null,
    });
    assert.deepEqual((back.json.scenario as { suites: string[] }).suites, [
      "custom",
    ]);
  } finally {
    await api.close();
  }
});

test("catalog-groups/move: не-custom сценарий → 400", async () => {
  const { store } = makeStore();
  const api = await startApi(store);
  try {
    const res = await req(`${api.url}/api/v1/qa/catalog-groups/move`, "POST", {
      scenarioId: "web.chat-send",
      groupName: "X",
    });
    assert.equal(res.status, 400);
  } finally {
    await api.close();
  }
});

test("catalog-groups/copy: создаёт копию с новым id", async () => {
  const { store, customScenarios } = makeStore();
  const api = await startApi(store);
  try {
    const created = await req(`${api.url}/api/v1/qa/custom-scenarios`, "POST", {
      title: "Оригинал",
      steps: [{ type: "open_page", path: "/chat" }],
    });
    const scenarioId = (created.json.scenario as { id: string }).id;

    const copy = await req(`${api.url}/api/v1/qa/catalog-groups/copy`, "POST", {
      scenarioId,
    });
    assert.equal(copy.status, 201);
    const copyDoc = copy.json.scenario as { id: string; title: string };
    assert.notEqual(copyDoc.id, scenarioId);
    assert.match(copyDoc.title, /копия/);
    assert.equal(customScenarios.docs.length, 2);
  } finally {
    await api.close();
  }
});

test("catalog-groups/copy-builtin: со steps → 201, без steps → 400", async () => {
  const { store } = makeStore();
  const dir = await mkdtemp(join(tmpdir(), "qa-catalog-"));
  const catalogPath = join(dir, "catalog.json");
  await writeFile(
    catalogPath,
    JSON.stringify({
      scenarios: [
        {
          id: "builtin.with-steps",
          title: "С шагами",
          steps: [{ type: "open_page", path: "/chat" }],
        },
        { id: "builtin.no-steps", title: "Без шагов", checks: [] },
      ],
    }),
    "utf8",
  );
  const api = await startApi(store, catalogPath);
  try {
    const ok = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.with-steps" },
    );
    assert.equal(ok.status, 201);
    assert.match((ok.json.scenario as { id: string }).id, /^custom\./);

    const bad = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.no-steps" },
    );
    assert.equal(bad.status, 400);

    const missing = await req(
      `${api.url}/api/v1/qa/catalog-groups/copy-builtin`,
      "POST",
      { scenarioId: "builtin.nope" },
    );
    assert.equal(missing.status, 404);
  } finally {
    await api.close();
  }
});

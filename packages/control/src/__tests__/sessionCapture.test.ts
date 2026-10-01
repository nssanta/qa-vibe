import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { accountsRouter } from "../http/routes/accounts.js";
import type { Store } from "../store/mongo.js";
import { Vault } from "../vault/vault.js";
import {
  BrowserSessionCaptureRegistry,
  type BrowserSessionCaptureRuntime,
} from "../vault/browserSessionCapture.js";
import { FakeCollection } from "./fakeMongo.js";

const KEY = "3".repeat(64);

class FakeCaptureRuntime implements BrowserSessionCaptureRuntime {
  readonly inputs: unknown[] = [];
  closed = false;

  async input(cmd: unknown): Promise<void> {
    this.inputs.push(cmd);
  }

  async frame(): Promise<{ body: Buffer; contentType: string }> {
    return { body: Buffer.from("synthetic-frame"), contentType: "image/jpeg" };
  }

  async storageState(): Promise<unknown> {
    return {
      cookies: [
        { name: "session", value: "never-return-this", domain: "qa.example" },
      ],
      origins: [],
    };
  }

  location(): { origin: string; path: string } {
    return { origin: "https://qa.example", path: "/login" };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function makeApi(): {
  url: string;
  close: () => Promise<void>;
  runtime: FakeCaptureRuntime;
  opened: string[];
  sessions: FakeCollection;
} {
  const vaultAccounts = new FakeCollection();
  const sessions = new FakeCollection();
  const projects = new FakeCollection();
  const settings = new FakeCollection();
  const projectId = new ObjectId();
  projects.docs.push({
    _id: projectId,
    name: "generic QA target",
    isDefault: true,
    createdAt: new Date(),
    activeTargetId: "target-dev",
    targets: [
      {
        id: "target-dev",
        name: "QA dev",
        env: "dev",
        webUrl: "https://qa.example/login",
      },
    ],
  });
  settings.docs.push({ _id: "active", projectId: String(projectId) } as never);
  const store = {
    vaultAccounts,
    vaultSessions: sessions,
    projects,
    settings,
  } as unknown as Store;
  const vault = new Vault(store, KEY);
  const runtime = new FakeCaptureRuntime();
  const opened: string[] = [];
  const captures = new BrowserSessionCaptureRegistry(
    {
      open: async (url) => {
        opened.push(url);
        return runtime;
      },
    },
    60_000,
  );
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1/qa",
    accountsRouter({ store, vault, sessionCaptures: captures }),
  );
  const server = app.listen(0);
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
    runtime,
    opened,
    sessions,
  };
}

async function json(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    json: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
    text,
  };
}

test("managed capture starts a fresh selected target and only saves after explicit confirmation", async () => {
  const api = makeApi();
  try {
    const start = await json(
      `${api.url}/api/v1/qa/vault/session-captures`,
      "POST",
      {
        env: "dev",
        role: "user",
        email: "qa@example.test",
        targetId: "target-dev",
      },
    );
    assert.equal(start.status, 201);
    assert.deepEqual(api.opened, ["https://qa.example/login"]);
    assert.doesNotMatch(start.text, /qa@example\.test|never-return-this/i);
    const capture = start.json.capture as {
      id: string;
      location?: { path?: string };
    };
    assert.ok(capture.id);
    assert.equal(capture.location?.path, "/login");
    assert.equal(
      api.sessions.docs.length,
      0,
      "opening/login must not write Vault",
    );

    const input = await json(
      `${api.url}/api/v1/qa/vault/session-captures/${capture.id}/input`,
      "POST",
      { type: "key", text: "private-password" },
    );
    assert.equal(input.status, 200);
    assert.doesNotMatch(input.text, /private-password/i);
    assert.equal(api.runtime.inputs.length, 1);

    const frame = await fetch(
      `${api.url}/api/v1/qa/vault/session-captures/${capture.id}/frame`,
    );
    assert.equal(frame.status, 200);
    assert.equal(frame.headers.get("cache-control"), "no-store");
    assert.equal(await frame.text(), "synthetic-frame");
    assert.equal(
      api.sessions.docs.length,
      0,
      "frame must not create an artifact/session",
    );

    const rejected = await json(
      `${api.url}/api/v1/qa/vault/session-captures/${capture.id}/save`,
      "POST",
      {},
    );
    assert.equal(rejected.status, 400);
    assert.equal(api.sessions.docs.length, 0);

    const saved = await json(
      `${api.url}/api/v1/qa/vault/session-captures/${capture.id}/save`,
      "POST",
      { confirmed: true, label: "OAuth QA", authMethod: "oauth" },
    );
    assert.equal(saved.status, 201);
    assert.equal(api.sessions.docs.length, 1);
    assert.equal(api.sessions.docs[0]?.email, "qa@example.test");
    assert.equal(api.sessions.docs[0]?.authMethod, "oauth");
    assert.doesNotMatch(
      String(api.sessions.docs[0]?.storageStateEnc),
      /never-return-this/,
    );
    assert.equal(api.runtime.closed, true);
    assert.doesNotMatch(saved.text, /never-return-this|qa@example\.test/i);
  } finally {
    await api.close();
  }
});

test("managed capture rejects a target outside the selected account environment", async () => {
  const api = makeApi();
  try {
    const mismatch = await json(
      `${api.url}/api/v1/qa/vault/session-captures`,
      "POST",
      {
        env: "prod",
        role: "user",
        email: "qa@example.test",
        targetId: "target-dev",
      },
    );
    assert.equal(mismatch.status, 400);
    assert.match(String(mismatch.json.error), /не совпадает/);
    assert.deepEqual(api.opened, []);
  } finally {
    await api.close();
  }
});

test("cancelled managed capture drops its frame and process-local record without Vault write", async () => {
  const api = makeApi();
  try {
    const start = await json(
      `${api.url}/api/v1/qa/vault/session-captures`,
      "POST",
      {
        env: "dev",
        role: "user",
        email: "qa@example.test",
        targetId: "target-dev",
      },
    );
    assert.equal(start.status, 201);
    const id = (start.json.capture as { id: string }).id;
    assert.ok(id);

    const cancelled = await json(
      `${api.url}/api/v1/qa/vault/session-captures/${id}`,
      "DELETE",
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.ok, true);
    assert.equal(api.runtime.closed, true);
    assert.equal(api.sessions.docs.length, 0);

    const state = await fetch(
      `${api.url}/api/v1/qa/vault/session-captures/${id}`,
    );
    assert.equal(state.status, 404);
    const frame = await fetch(
      `${api.url}/api/v1/qa/vault/session-captures/${id}/frame`,
    );
    assert.equal(frame.status, 404);
  } finally {
    await api.close();
  }
});

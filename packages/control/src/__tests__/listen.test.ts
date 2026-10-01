import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { EventEmitter } from "node:events";
import express, { type Express } from "express";
import { listenHttp } from "../http/listen.js";

test("listenHttp resolves only after the requested socket is listening", async () => {
  const server = await listenHttp(express(), 0, "127.0.0.1");
  try {
    assert.equal(server.listening, true);
    assert.equal((server.address() as AddressInfo).address, "127.0.0.1");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Express 5 address-in-use callbacks reject startup instead of reporting readiness", async () => {
  const server = await listenHttp(express(), 0, "127.0.0.1");
  try {
    const { port } = server.address() as AddressInfo;
    await assert.rejects(() => listenHttp(express(), port, "127.0.0.1"), {
      code: "EADDRINUSE",
    });
    assert.equal(server.listening, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("listenHttp also handles an error supplied only through the Express callback", async () => {
  const error = Object.assign(new Error("fixture port collision"), {
    code: "EADDRINUSE",
  });
  const app = {
    listen(_port: number, _host: string, callback: (error?: Error) => void) {
      const server = new EventEmitter();
      queueMicrotask(() => callback(error));
      return server;
    },
  } as unknown as Express;
  await assert.rejects(() => listenHttp(app, 1234, "127.0.0.1"), {
    code: "EADDRINUSE",
  });
});

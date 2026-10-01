import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";
import {
  captureBrowserSession,
  saveBrowserSession,
  validateCaptureOptions,
} from "../auth/captureSession";

test("capture validates target, output and timeout before any browser launch", () => {
  for (const url of [
    "relative",
    "ftp://localhost",
    `https://${["synthetic-user", "synthetic-pass"].join(":")}@example.test`,
  ])
    assert.throws(
      () => validateCaptureOptions({ url, outPath: "/tmp/unused.json" }),
      /HTTP\(S\)/,
    );
  assert.throws(
    () => validateCaptureOptions({ url: "http://localhost", outPath: " " }),
    /output/,
  );
  for (const timeoutMs of [0, -1, NaN, Infinity])
    assert.throws(
      () =>
        validateCaptureOptions({
          url: "http://localhost",
          outPath: "/tmp/unused.json",
          timeoutMs,
        }),
      /timeout/,
    );
});
test("a readiness selector alone never authorizes capture", async () => {
  await assert.rejects(
    captureBrowserSession({
      url: "http://127.0.0.1",
      outPath: "/tmp/unused.json",
      readySelector: "#signed-in",
    }),
    /explicit completion confirmation/,
  );
});
test("saved state includes IndexedDB and is written owner-only without logging contents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qa-state-unit-"));
  const out = join(dir, "nested", "session.json");
  const state = {
    cookies: [],
    origins: [
      {
        origin: "http://127.0.0.1",
        localStorage: [{ name: "fixture", value: "synthetic" }],
      },
    ],
  };
  const context = {
    storageState: async (options: unknown) => {
      assert.deepEqual(options, { indexedDB: true });
      return state;
    },
  } as unknown as BrowserContext;
  try {
    await saveBrowserSession(context, out);
    assert.deepEqual(JSON.parse(await readFile(out, "utf8")), state);
    if (process.platform !== "win32")
      assert.equal((await stat(out)).mode & 0o777, 0o600);
    await saveBrowserSession(context, out);
    assert.deepEqual(JSON.parse(await readFile(out, "utf8")), state);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

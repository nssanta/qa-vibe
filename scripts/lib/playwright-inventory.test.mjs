import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { collectJson } from "./playwright-inventory.mjs";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

function writeSplitUtf8(stream, text) {
  // Split every multibyte character, deterministically exercising decoder state.
  for (const byte of Buffer.from(text, "utf8"))
    stream.write(Buffer.from([byte]));
  stream.end();
}

test("Playwright JSON collector preserves titles split across UTF-8 chunks", async () => {
  const child = fakeChild();
  const pending = collectJson(child);
  const report = {
    title: "Проверка изображения 🥭",
    nested: { status: "готово" },
  };
  writeSplitUtf8(child.stdout, "report prefix\n" + JSON.stringify(report));
  child.stderr.end();
  child.emit("close", 0);
  assert.deepEqual(await pending, report);
});

test("Playwright failure diagnostics preserve split UTF-8 stderr", async () => {
  const child = fakeChild();
  const pending = collectJson(child);
  child.stdout.end();
  writeSplitUtf8(child.stderr, "Ошибка проверки 🥭");
  child.emit("close", 1);
  await assert.rejects(pending, {
    message: "playwright --list failed (1): Ошибка проверки 🥭",
  });
});

test("stable test identity excludes location and preserves project/file/title boundaries", async () => {
  const { stableTestId } = await import("./playwright-inventory.mjs");
  assert.equal(
    stableTestId("demo web", "tests/example.spec.ts", [
      "Group / one",
      "Проверка",
    ]),
    "demo%20web/tests/example.spec.ts#Group%20%2F%20one/%D0%9F%D1%80%D0%BE%D0%B2%D0%B5%D1%80%D0%BA%D0%B0",
  );
  assert.notEqual(
    stableTestId("a", "tests/x", ["one/two"]),
    stableTestId("a", "tests/x", ["one", "two"]),
  );
});

test("inventory refuses an implicit all-projects selection", async () => {
  const { buildPlaywrightInventory } =
    await import("./playwright-inventory.mjs");
  for (const projects of [[], ["atlas", "atlas"], [""]]) {
    await assert.rejects(
      buildPlaywrightInventory({ projects }),
      /unique project selection/,
    );
  }
});

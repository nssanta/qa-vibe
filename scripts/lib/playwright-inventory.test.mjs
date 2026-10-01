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

/**
 * Юнит-тесты чистой функции пиксельного сравнения PNG (visual/compare.ts).
 *
 * Комплементарны маршрутным тестам (visualExtras.test.ts): здесь проверяется
 * сама метрика diffRatio/dimsMismatch без HTTP-слоя.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { comparePng } from "../visual/compare.js";

/** PNG заданного размера, залитый одним цветом → base64. */
function pngBase64(
  width: number,
  height: number,
  rgba: [number, number, number, number],
): string {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png).toString("base64");
}

test("comparePng: идентичные кадры → diffRatio 0, без mismatch размеров", () => {
  const a = pngBase64(8, 8, [255, 0, 0, 255]);
  const res = comparePng(a, a);
  assert.equal(res.diffRatio, 0);
  assert.equal(res.dimsMismatch, false);
  assert.equal(res.totalPixels, 64);
});

test("comparePng: разный цвет → большая доля отличий", () => {
  const red = pngBase64(8, 8, [255, 0, 0, 255]);
  const blue = pngBase64(8, 8, [0, 0, 255, 255]);
  const res = comparePng(red, blue);
  assert.ok(
    res.diffRatio > 0.5,
    `ожидали большой diff, получили ${res.diffRatio}`,
  );
  assert.equal(res.dimsMismatch, false);
});

test("comparePng: разные размеры → dimsMismatch, diffRatio 1", () => {
  const a = pngBase64(8, 8, [255, 0, 0, 255]);
  const b = pngBase64(10, 8, [255, 0, 0, 255]);
  const res = comparePng(a, b);
  assert.equal(res.dimsMismatch, true);
  assert.equal(res.diffRatio, 1);
  assert.deepEqual(res.actualDims, { width: 10, height: 8 });
});

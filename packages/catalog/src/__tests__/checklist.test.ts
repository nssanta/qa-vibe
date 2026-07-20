/** Юнит-тесты ручного чек-листа `manualChecklist`. */

import { test } from "node:test";
import assert from "node:assert/strict";

import { manualChecklist } from "../manual/checklist.js";
import { ScenarioMetaSchema } from "../schema.js";

test("чек-лист непустой", () => {
  assert.ok(manualChecklist.length >= 7);
});

test("все пункты валидны по схеме", () => {
  for (const item of manualChecklist) {
    assert.doesNotThrow(() => ScenarioMetaSchema.parse(item));
  }
});

test('все пункты — kind "manual" и входят в наборы manual+daily', () => {
  for (const item of manualChecklist) {
    assert.equal(item.kind, "manual");
    assert.ok(item.suites.includes("manual"));
    assert.ok(item.suites.includes("daily"));
  }
});

test("id уникальны", () => {
  const ids = manualChecklist.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("у каждого пункта 2–4 проверки", () => {
  for (const item of manualChecklist) {
    assert.ok(item.checks.length >= 2 && item.checks.length <= 4, item.id);
  }
});

test("пункт платежа помечен destructive и покрывает попап и начисление", () => {
  const payment = manualChecklist.find((item) => item.id.includes("payment"));
  assert.ok(payment, "ожидался пункт про платёж");
  assert.equal(payment!.destructive, true);
  const joined = payment!.checks.map((c) => c.text).join(" ");
  assert.match(joined, /попап/i);
  assert.match(joined, /кредит|баланс/i);
});

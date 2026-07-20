import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFlaky } from "../analytics/flaky.js";
import type { RunTestResult } from "../store/types.js";

/** Компактный конструктор результата теста для тестов. */
function t(
  overrides: Partial<RunTestResult> & Pick<RunTestResult, "title" | "status">,
): RunTestResult {
  return {
    project: "web-guest",
    durationMs: 10,
    ...overrides,
  };
}

test("computeFlaky: пустое окно прогонов → пустой список", () => {
  assert.deepEqual(computeFlaky([]), []);
});

test("computeFlaky: прогоны без perTest (пустые массивы) → пустой список", () => {
  assert.deepEqual(computeFlaky([[], [], []]), []);
});

test("computeFlaky: все зелёные → score 0, flips 0", () => {
  const runs = [
    [t({ scenarioId: "a", title: "A", status: "passed" })],
    [t({ scenarioId: "a", title: "A", status: "passed" })],
    [t({ scenarioId: "a", title: "A", status: "passed" })],
  ];
  const stats = computeFlaky(runs);
  assert.equal(stats.length, 1);
  assert.equal(stats[0]?.testId, "a");
  assert.equal(stats[0]?.appearances, 3);
  assert.equal(stats[0]?.failures, 0);
  assert.equal(stats[0]?.flips, 0);
  assert.equal(stats[0]?.score, 0);
  assert.equal(stats[0]?.lastStatus, "passed");
});

test("computeFlaky: чередование passed/failed каждый прогон → максимальный score", () => {
  const runs = [
    [t({ scenarioId: "a", title: "A", status: "passed" })],
    [t({ scenarioId: "a", title: "A", status: "failed" })],
    [t({ scenarioId: "a", title: "A", status: "passed" })],
    [t({ scenarioId: "a", title: "A", status: "failed" })],
  ];
  const stats = computeFlaky(runs);
  assert.equal(stats[0]?.appearances, 4);
  assert.equal(stats[0]?.failures, 2);
  assert.equal(stats[0]?.flips, 3); // перевороты между каждой парой соседних
  assert.equal(stats[0]?.score, 1); // 3 / (4-1)
  assert.equal(stats[0]?.lastStatus, "failed");
});

test("computeFlaky: тест встретился один раз → score 0 (нет соседей)", () => {
  const runs = [
    [t({ scenarioId: "a", title: "A", status: "failed" })],
    [], // тест отсутствует
  ];
  const stats = computeFlaky(runs);
  assert.equal(stats[0]?.appearances, 1);
  assert.equal(stats[0]?.flips, 0);
  assert.equal(stats[0]?.score, 0);
});

test("computeFlaky: тест исчез из каталога в середине окна — appearances меньше длины окна", () => {
  const runs = [
    [t({ scenarioId: "a", title: "A", status: "failed" })],
    [t({ scenarioId: "a", title: "A", status: "passed" })],
    [], // сценарий убрали из каталога
    [], // и не вернули
  ];
  const stats = computeFlaky(runs);
  assert.equal(stats.length, 1);
  assert.equal(stats[0]?.appearances, 2);
  assert.equal(stats[0]?.flips, 1);
  assert.equal(stats[0]?.score, 1); // 1 / (2-1)
  // lastStatus — статус последнего появления, а не последнего прогона окна.
  assert.equal(stats[0]?.lastStatus, "passed");
});

test("computeFlaky: skipped не считается переворотом, но входит в appearances", () => {
  const runs = [
    [t({ scenarioId: "a", title: "A", status: "failed" })],
    [t({ scenarioId: "a", title: "A", status: "skipped" })],
    [t({ scenarioId: "a", title: "A", status: "failed" })],
  ];
  const stats = computeFlaky(runs);
  assert.equal(stats[0]?.appearances, 3);
  // skipped пропускается при поиске соседа: failed → failed (сквозь skipped) — не флип.
  assert.equal(stats[0]?.flips, 0);
  assert.equal(stats[0]?.lastStatus, "failed");
});

test("computeFlaky: несколько тестов считаются независимо", () => {
  const runs = [
    [
      t({ scenarioId: "a", title: "A", status: "passed" }),
      t({ scenarioId: "b", title: "B", status: "failed" }),
    ],
    [
      t({ scenarioId: "a", title: "A", status: "failed" }),
      t({ scenarioId: "b", title: "B", status: "failed" }),
    ],
  ];
  const stats = computeFlaky(runs);
  const byId = new Map(stats.map((s) => [s.testId, s]));
  assert.equal(byId.get("a")?.flips, 1);
  assert.equal(byId.get("b")?.flips, 0);
  assert.equal(byId.get("b")?.failures, 2);
});

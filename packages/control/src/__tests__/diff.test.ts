import { test } from "node:test";
import assert from "node:assert/strict";
import { diffRuns } from "../analytics/diff.js";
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

test("diffRuns: оба прогона пустые → все списки пустые", () => {
  const diff = diffRuns([], []);
  assert.deepEqual(diff.newlyFailed, []);
  assert.deepEqual(diff.fixed, []);
  assert.deepEqual(diff.stillFailing, []);
  assert.deepEqual(diff.flakyCandidates, []);
  assert.deepEqual(diff.summary, {
    newlyFailed: 0,
    fixed: 0,
    stillFailing: 0,
    flakyCandidates: 0,
  });
});

test("diffRuns: все зелёные в обоих прогонах → пустые списки", () => {
  const base = [
    t({ scenarioId: "a", title: "A", status: "passed" }),
    t({ scenarioId: "b", title: "B", status: "passed" }),
  ];
  const cur = [
    t({ scenarioId: "a", title: "A", status: "passed" }),
    t({ scenarioId: "b", title: "B", status: "passed" }),
  ];
  const diff = diffRuns(cur, base);
  assert.deepEqual(diff.summary, {
    newlyFailed: 0,
    fixed: 0,
    stillFailing: 0,
    flakyCandidates: 0,
  });
});

test("diffRuns: newlyFailed — было passed, стало failed", () => {
  const base = [t({ scenarioId: "a", title: "A", status: "passed" })];
  const cur = [t({ scenarioId: "a", title: "A", status: "failed" })];
  const diff = diffRuns(cur, base);
  assert.equal(diff.newlyFailed.length, 1);
  assert.equal(diff.newlyFailed[0]?.testId, "a");
  assert.deepEqual(diff.fixed, []);
  assert.deepEqual(diff.stillFailing, []);
});

test("diffRuns: fixed — было failed, стало passed", () => {
  const base = [t({ scenarioId: "a", title: "A", status: "failed" })];
  const cur = [t({ scenarioId: "a", title: "A", status: "passed" })];
  const diff = diffRuns(cur, base);
  assert.equal(diff.fixed.length, 1);
  assert.equal(diff.fixed[0]?.testId, "a");
});

test("diffRuns: stillFailing — failed в обоих", () => {
  const base = [t({ scenarioId: "a", title: "A", status: "failed" })];
  const cur = [t({ scenarioId: "a", title: "A", status: "timedOut" })];
  const diff = diffRuns(cur, base);
  assert.equal(diff.stillFailing.length, 1);
  assert.equal(diff.stillFailing[0]?.testId, "a");
});

test("diffRuns: flakyCandidates — статус flaky в текущем прогоне", () => {
  const base = [t({ scenarioId: "a", title: "A", status: "passed" })];
  const cur = [t({ scenarioId: "a", title: "A", status: "flaky" })];
  const diff = diffRuns(cur, base);
  assert.equal(diff.flakyCandidates.length, 1);
  // flaky не считается ни newlyFailed (не failing-статус), ни fixed/stillFailing.
  assert.deepEqual(diff.newlyFailed, []);
  assert.deepEqual(diff.fixed, []);
  assert.deepEqual(diff.stillFailing, []);
});

test("diffRuns: первый прогон suite+env (baseline пуст) — упавшие уходят в newlyFailed", () => {
  const cur = [
    t({ scenarioId: "a", title: "A", status: "passed" }),
    t({ scenarioId: "b", title: "B", status: "failed" }),
  ];
  const diff = diffRuns(cur, []);
  assert.equal(diff.newlyFailed.length, 1);
  assert.equal(diff.newlyFailed[0]?.testId, "b");
  assert.deepEqual(diff.fixed, []);
  assert.deepEqual(diff.stillFailing, []);
});

test("diffRuns: тест исчез из каталога (был в baseline, нет в current) — не ломает и не учитывается", () => {
  const base = [
    t({ scenarioId: "a", title: "A", status: "failed" }),
    t({ scenarioId: "gone", title: "Gone", status: "passed" }),
  ];
  const cur = [t({ scenarioId: "a", title: "A", status: "passed" })];
  const diff = diffRuns(cur, base);
  assert.equal(diff.fixed.length, 1);
  assert.equal(diff.fixed[0]?.testId, "a");
  // "gone" нигде не встречается — ни ошибок, ни записей о нём.
  const allIds = [
    ...diff.newlyFailed,
    ...diff.fixed,
    ...diff.stillFailing,
    ...diff.flakyCandidates,
  ].map((e) => e.testId);
  assert.ok(!allIds.includes("gone"));
});

test("diffRuns: ключ по title+project для тестов без scenarioId", () => {
  const base = [
    t({ title: "Без сценария", status: "passed", project: "admin" }),
  ];
  const cur = [
    t({ title: "Без сценария", status: "failed", project: "admin" }),
  ];
  const diff = diffRuns(cur, base);
  assert.equal(diff.newlyFailed.length, 1);
  assert.equal(diff.newlyFailed[0]?.testId, "Без сценария::admin");
});

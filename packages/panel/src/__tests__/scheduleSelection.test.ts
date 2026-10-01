import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleScenarioSelection } from "../scheduleSelection";

const catalog = [
  { id: "custom.one", suites: ["smoke"] },
  { id: "custom.two", suites: ["smoke", "full"] },
];

test("metadata edits preserve an exact saved scenario subset even when its suite grows", () => {
  const saved = { suite: "smoke", scenarios: ["custom.one"] };
  assert.deepEqual(scheduleScenarioSelection(saved, "smoke", catalog), [
    "custom.one",
  ]);
  assert.notEqual(
    scheduleScenarioSelection(saved, "smoke", catalog),
    saved.scenarios,
  );
});

test("new schedules and explicitly changed suites derive their own scenario selection", () => {
  assert.deepEqual(scheduleScenarioSelection(undefined, "smoke", catalog), [
    "custom.one",
    "custom.two",
  ]);
  assert.deepEqual(
    scheduleScenarioSelection(
      { suite: "smoke", scenarios: ["custom.one"] },
      "full",
      catalog,
    ),
    ["custom.two"],
  );
});

test("legacy suite schedules and scenario-only schedules preserve their meaning", () => {
  assert.equal(
    scheduleScenarioSelection({ suite: "smoke" }, "smoke", catalog),
    undefined,
  );
  assert.deepEqual(
    scheduleScenarioSelection({ scenarios: ["custom.one"] }, "", catalog),
    ["custom.one"],
  );
});

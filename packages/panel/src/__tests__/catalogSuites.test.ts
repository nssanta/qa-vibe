import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogSuitePresets, catalogSuiteScenarioIds } from "../constants";
import { suiteScenarioCount } from "../format";

const catalog = [
  {
    id: "atlas.home",
    kind: "auto",
    suites: ["smoke"],
    sourceFile: "tests/browser/home.spec.ts",
  },
  { id: "custom.checkout", kind: "auto", suites: ["smoke", "checkout"] },
  {
    id: "manual.accessibility",
    kind: "manual",
    suites: ["manual-only", "smoke"],
  },
];

test("suite cards reflect only runnable active catalogue memberships", () => {
  assert.deepEqual(
    catalogSuitePresets(catalog).map((suite) => suite.id),
    ["checkout", "smoke"],
  );
  assert.deepEqual(catalogSuitePresets([]), []);
});

test("generic suite count includes authored scenarios without a source file", () => {
  assert.equal(suiteScenarioCount("smoke", catalog), 2);
  assert.equal(suiteScenarioCount("checkout", catalog), 1);
  assert.equal(suiteScenarioCount("unknown", catalog), 0);
  assert.equal(suiteScenarioCount("all", catalog), 0);
});

test("suite launching resolves exact IDs and never expands unknown names", () => {
  assert.deepEqual(catalogSuiteScenarioIds("smoke", catalog), [
    "atlas.home",
    "custom.checkout",
  ]);
  assert.deepEqual(catalogSuiteScenarioIds("checkout", catalog), [
    "custom.checkout",
  ]);
  assert.deepEqual(catalogSuiteScenarioIds("all", catalog), []);
});

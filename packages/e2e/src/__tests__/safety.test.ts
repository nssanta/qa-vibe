import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProfile } from "../env";
import {
  assertStepAllowed,
  isLoopbackHost,
  scenarioSkipReason,
  targetsProduction,
} from "../env/safety";

const scenario = { envPolicy: {}, requires: [], destructive: false };
test("remote URLs get strict production policy even when labelled local/dev", () => {
  for (const QA_ENV of ["local", "dev"]) {
    const profile = resolveProfile({
      QA_ENV,
      E2E_BASE_URL: "https://dev.example.test",
    });
    assert.equal(targetsProduction(profile), true);
    assert.match(
      scenarioSkipReason(
        { ...scenario, envPolicy: { prod: "skip" } },
        profile,
      )!,
      /prod/,
    );
  }
  assert.equal(targetsProduction(resolveProfile({})), false);
  assert.equal(targetsProduction(resolveProfile({ QA_ENV: "prod" })), true);
});
test("only exact loopback hosts qualify as local", () => {
  for (const host of ["localhost", "LOCALHOST.", "127.0.0.1", "[::1]"])
    assert.equal(isLoopbackHost(host), true);
  for (const host of [
    "localhost.example.test",
    "127.0.0.1.example.test",
    "192.168.1.1",
    "dev.example.test",
  ])
    assert.equal(isLoopbackHost(host), false);
});
test("scenario policy and spending/destructive permissions remain independent", () => {
  assert.equal(scenarioSkipReason(scenario, resolveProfile({})), undefined);
  assert.match(
    scenarioSkipReason(
      { ...scenario, destructive: true },
      resolveProfile({ QA_ALLOW_CREDIT_SPEND: "1" }),
    )!,
    /DESTRUCTIVE/,
  );
  assert.match(
    scenarioSkipReason(
      { ...scenario, requires: ["llm"] },
      resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1" }),
    )!,
    /CREDIT_SPEND/,
  );
  assert.equal(
    scenarioSkipReason(
      { ...scenario, destructive: true },
      resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1" }),
    ),
    undefined,
  );
  assert.match(
    scenarioSkipReason(
      { ...scenario, envPolicy: { local: "skip" } },
      resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1", QA_ALLOW_CREDIT_SPEND: "1" }),
    )!,
    /envPolicy/,
  );
});
test("upload is gated and arbitrary JS needs both opt-ins", () => {
  assert.throws(
    () => assertStepAllowed("upload_asset", resolveProfile({})),
    /DESTRUCTIVE/,
  );
  assert.doesNotThrow(() =>
    assertStepAllowed(
      "upload_asset",
      resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1" }),
    ),
  );
  assert.throws(
    () =>
      assertStepAllowed(
        "eval_js",
        resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1" }),
      ),
    /CREDIT_SPEND/,
  );
  assert.throws(
    () =>
      assertStepAllowed(
        "eval_js",
        resolveProfile({ QA_ALLOW_CREDIT_SPEND: "1" }),
      ),
    /DESTRUCTIVE/,
  );
  assert.doesNotThrow(() =>
    assertStepAllowed(
      "eval_js",
      resolveProfile({ QA_ALLOW_CREDIT_SPEND: "1", QA_ALLOW_DESTRUCTIVE: "1" }),
    ),
  );
});
test("generic assertions do not require write permission", () => {
  for (const type of [
    "element_visible",
    "expect_text",
    "expect_no_errors",
    "wait",
    "expect_url",
    "expect_count",
    "expect_attribute",
    "expect_image_output",
  ] as const)
    assert.doesNotThrow(() => assertStepAllowed(type, resolveProfile({})));
});

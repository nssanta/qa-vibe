import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProfile } from "../env";
import {
  assertStepAllowed,
  isChatAllowed,
  isSeedingAllowed,
  scenarioSkipReason,
  targetsProduction,
} from "../env/safety";

const harmlessScenario = { envPolicy: {}, requires: [], destructive: false };

test("chat opt-in never overrides a denied spending switch", () => {
  for (const QA_ENV of ["local", "dev", "prod"]) {
    const profile = resolveProfile({ QA_ENV, QA_ALLOW_CREDIT_SPEND: "0" });
    assert.equal(isChatAllowed(profile, { E2E_ALLOW_CHAT: "1" }), false);
  }
  assert.equal(
    isChatAllowed(resolveProfile({ QA_ENV: "prod" }), { E2E_ALLOW_CHAT: "1" }),
    false,
  );
});

test("production chat requires both spending permission and chat enablement", () => {
  const profile = resolveProfile({
    QA_ENV: "prod",
    QA_ALLOW_CREDIT_SPEND: "1",
  });
  assert.equal(isChatAllowed(profile, {}), false);
  assert.equal(isChatAllowed(profile, { E2E_ALLOW_CHAT: "1" }), true);
  assert.equal(isChatAllowed(profile, { E2E_ALLOW_CHAT: "true" }), false);
  profile.capabilities.push("chat-spend");
  assert.equal(isChatAllowed(profile, {}), true);
});

test("explicit dev/local selections keep automatic chat enabled", () => {
  for (const QA_ENV of ["local", "dev"]) {
    assert.equal(isChatAllowed(resolveProfile({ QA_ENV }), {}), true);
  }
});

test("seeding requires both capability and destructive permission", () => {
  assert.equal(isSeedingAllowed(resolveProfile({ QA_ENV: "local" })), true);
  assert.equal(
    isSeedingAllowed(
      resolveProfile({ QA_ENV: "dev", QA_ALLOW_DESTRUCTIVE: "0" }),
    ),
    false,
  );
  assert.equal(
    isSeedingAllowed(
      resolveProfile({ QA_ENV: "prod", QA_CAPABILITIES: "internal-seeding" }),
    ),
    false,
  );
  assert.equal(
    isSeedingAllowed(
      resolveProfile({ QA_ENV: "prod", QA_ALLOW_DESTRUCTIVE: "1" }),
    ),
    false,
  );
  assert.equal(
    isSeedingAllowed(
      resolveProfile({
        QA_ENV: "prod",
        QA_ALLOW_DESTRUCTIVE: "1",
        QA_CAPABILITIES: "internal-seeding",
      }),
    ),
    true,
  );
});

test("read-only scenarios remain available on production", () => {
  assert.equal(
    scenarioSkipReason(harmlessScenario, resolveProfile({ QA_ENV: "prod" })),
    undefined,
  );
});

test("destructive scenario permission is checked independently of spending", () => {
  const scenario = { ...harmlessScenario, destructive: true };
  assert.match(
    scenarioSkipReason(
      scenario,
      resolveProfile({ QA_ENV: "prod", QA_ALLOW_CREDIT_SPEND: "1" }),
    )!,
    /QA_ALLOW_DESTRUCTIVE=1/,
  );
  assert.equal(
    scenarioSkipReason(
      scenario,
      resolveProfile({ QA_ENV: "prod", QA_ALLOW_DESTRUCTIVE: "1" }),
    ),
    undefined,
  );
});

test("all declared spending capabilities require the spending switch", () => {
  for (const capability of ["chat", "chat-spend", "llm", "credit-topup"]) {
    const scenario = { ...harmlessScenario, requires: [capability] };
    assert.match(
      scenarioSkipReason(scenario, resolveProfile({ QA_ENV: "prod" }))!,
      /QA_ALLOW_CREDIT_SPEND=1/,
    );
    assert.equal(
      scenarioSkipReason(
        scenario,
        resolveProfile({ QA_ENV: "prod", QA_ALLOW_CREDIT_SPEND: "1" }),
      ),
      undefined,
    );
  }
});

test("explicit envPolicy skip cannot be bypassed by safety opt-ins", () => {
  const profile = resolveProfile({
    QA_ENV: "prod",
    QA_ALLOW_DESTRUCTIVE: "1",
    QA_ALLOW_CREDIT_SPEND: "1",
  });
  assert.match(
    scenarioSkipReason(
      { ...harmlessScenario, envPolicy: { prod: "skip" } },
      profile,
    )!,
    /envPolicy.*prod/,
  );
});

test("each production URL override disables implicit dev/local write permissions", () => {
  for (const QA_ENV of ["local", "dev"]) {
    for (const key of ["WEB_URL", "ADMIN_URL", "TELEGRAM_URL", "API_URL"]) {
      const profile = resolveProfile({
        QA_ENV,
        [key]: "https://API.MARACUYA.RU./gateway",
      });
      assert.equal(targetsProduction(profile), true);
      assert.deepEqual(profile.safety, {
        allowCreditSpend: false,
        allowDestructive: false,
      });
      assert.match(
        scenarioSkipReason(
          { ...harmlessScenario, envPolicy: { prod: "skip" } },
          profile,
        )!,
        /envPolicy.*prod/,
      );
    }
  }
});

test("production override permits only independent explicit opt-ins", () => {
  const profile = resolveProfile({
    QA_ENV: "dev",
    API_URL: "https://maracuya.ru",
    QA_ALLOW_CREDIT_SPEND: "1",
  });
  assert.deepEqual(profile.safety, {
    allowCreditSpend: true,
    allowDestructive: false,
  });
});

test("production hostname detection uses a domain boundary", () => {
  for (const WEB_URL of [
    "https://maracuya.ru.example.test",
    "https://notmaracuya.ru",
    "https://chat.maracuya.dev",
    "http://localhost:3000",
  ]) {
    const profile = resolveProfile({ QA_ENV: "local", WEB_URL });
    assert.equal(targetsProduction(profile), false);
    assert.deepEqual(profile.safety, {
      allowCreditSpend: true,
      allowDestructive: true,
    });
  }
});

test("custom spending steps require an explicit production spending opt-in", () => {
  for (const type of ["chat_ask", "regenerate", "reply_message"] as const) {
    assert.throws(
      () => assertStepAllowed(type, resolveProfile({ QA_ENV: "prod" })),
      /QA_ALLOW_CREDIT_SPEND=1/,
    );
    assert.doesNotThrow(() =>
      assertStepAllowed(
        type,
        resolveProfile({ QA_ENV: "prod", QA_ALLOW_CREDIT_SPEND: "1" }),
      ),
    );
  }
});

test("custom mutations/uploads require destructive permission", () => {
  for (const type of [
    "rename_chat",
    "delete_chat",
    "delete_message",
    "create_agent",
    "delete_agent",
    "upload_file",
    "upload_asset",
  ] as const) {
    assert.throws(
      () => assertStepAllowed(type, resolveProfile({ QA_ENV: "prod" })),
      /QA_ALLOW_DESTRUCTIVE=1/,
    );
    assert.doesNotThrow(() =>
      assertStepAllowed(
        type,
        resolveProfile({ QA_ENV: "prod", QA_ALLOW_DESTRUCTIVE: "1" }),
      ),
    );
  }
});

test("arbitrary JS requires both opt-ins rather than claiming to infer its effects", () => {
  assert.throws(
    () =>
      assertStepAllowed(
        "eval_js",
        resolveProfile({ QA_ENV: "prod", QA_ALLOW_DESTRUCTIVE: "1" }),
      ),
    /QA_ALLOW_CREDIT_SPEND=1/,
  );
  assert.throws(
    () =>
      assertStepAllowed(
        "eval_js",
        resolveProfile({ QA_ENV: "prod", QA_ALLOW_CREDIT_SPEND: "1" }),
      ),
    /QA_ALLOW_DESTRUCTIVE=1/,
  );
  assert.doesNotThrow(() =>
    assertStepAllowed(
      "eval_js",
      resolveProfile({
        QA_ENV: "prod",
        QA_ALLOW_CREDIT_SPEND: "1",
        QA_ALLOW_DESTRUCTIVE: "1",
      }),
    ),
  );
});

test("read-only DSL checks keep working with both safety switches off", () => {
  for (const type of [
    "element_visible",
    "expect_text",
    "expect_no_errors",
    "wait",
    "expect_url",
    "expect_count",
    "expect_attribute",
    "expect_image_output",
  ] as const) {
    assert.doesNotThrow(() =>
      assertStepAllowed(type, resolveProfile({ QA_ENV: "prod" })),
    );
  }
});

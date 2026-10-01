import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProfile, LOCAL_FIXTURE_URL } from "../env";

test("every environment defaults to the local fixture with restrictive safety", () => {
  for (const QA_ENV of [undefined, "", "local", "dev", "prod"]) {
    const profile = resolveProfile({ QA_ENV });
    assert.equal(profile.urls.web, LOCAL_FIXTURE_URL);
    assert.deepEqual(profile.safety, {
      allowCreditSpend: false,
      allowDestructive: false,
    });
  }
});
test("selected URL is explicit and E2E_BASE_URL wins", () => {
  assert.equal(
    resolveProfile({ WEB_URL: "https://target.example.test" }).urls.web,
    "https://target.example.test",
  );
  assert.equal(
    resolveProfile({
      E2E_BASE_URL: "http://127.0.0.1:9999",
      WEB_URL: "https://ignored.example.test",
    }).urls.web,
    "http://127.0.0.1:9999",
  );
});
test("unknown environments, malformed targets, protocols and embedded credentials fail", () => {
  assert.throws(() => resolveProfile({ QA_ENV: "unknown" }), /QA_ENV/);
  for (const E2E_BASE_URL of [
    "relative/path",
    "ftp://localhost",
    `https://${["synthetic-user", "synthetic-pass"].join(":")}@example.test`,
  ])
    assert.throws(() => resolveProfile({ E2E_BASE_URL }), /HTTP\(S\)/);
});
test("safety permissions are independent and only exact 1 enables them", () => {
  assert.deepEqual(resolveProfile({ QA_ALLOW_DESTRUCTIVE: "1" }).safety, {
    allowCreditSpend: false,
    allowDestructive: true,
  });
  assert.deepEqual(resolveProfile({ QA_ALLOW_CREDIT_SPEND: "1" }).safety, {
    allowCreditSpend: true,
    allowDestructive: false,
  });
  for (const value of [undefined, "", "0", "false", "true", " 1 "])
    assert.deepEqual(
      resolveProfile({
        QA_ALLOW_CREDIT_SPEND: value,
        QA_ALLOW_DESTRUCTIVE: value,
      }).safety,
      { allowCreditSpend: false, allowDestructive: false },
    );
});
test("profiles are independently mutable", () => {
  const first = resolveProfile({});
  first.urls.web = "changed";
  first.safety.allowCreditSpend = true;
  assert.equal(resolveProfile({}).urls.web, LOCAL_FIXTURE_URL);
  assert.equal(resolveProfile({}).safety.allowCreditSpend, false);
});

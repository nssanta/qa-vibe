import assert from "node:assert/strict";
import test from "node:test";
import { platformProcessEnv } from "./platform-process-env.mjs";

const source = {
  PATH: "/example/bin",
  HOME: "/example/home",
  QA_BROWSER_EXECUTABLE_PATH: "/example/chromium",
  HTTP_PROXY: "http://example.test:8080",
  HTTPS_PROXY: "http://example.test:8080",
  ALL_PROXY: "http://example.test:8080",
  NO_PROXY: "localhost,127.0.0.1",
  http_proxy: "http://example.test:8080",
  https_proxy: "http://example.test:8080",
  all_proxy: "http://example.test:8080",
  no_proxy: "localhost,127.0.0.1",
  QA_MONGO_URI: "not-inherited",
  QA_VAULT_KEY: "not-inherited",
  E2E_ACCESS_TOKEN: "not-inherited",
  OPENAI_API_KEY: "not-inherited",
  INTERNAL_SECRET: "not-inherited",
  CI: "1",
};

test("default harness environment excludes proxy settings and application credentials", () => {
  assert.deepEqual(platformProcessEnv(source), {
    PATH: source.PATH,
    HOME: source.HOME,
    QA_BROWSER_EXECUTABLE_PATH: source.QA_BROWSER_EXECUTABLE_PATH,
  });
});

test("external opt-in preserves existing standard proxy settings only", () => {
  const result = platformProcessEnv(source, { inheritProxy: true });
  for (const key of Object.keys(source).filter((key) => /proxy/i.test(key))) {
    assert.equal(result[key], source[key]);
  }
  for (const key of [
    "QA_MONGO_URI",
    "QA_VAULT_KEY",
    "E2E_ACCESS_TOKEN",
    "OPENAI_API_KEY",
    "INTERNAL_SECRET",
    "CI",
  ]) {
    assert.equal(result[key], undefined);
  }
  assert.equal(Object.keys(result).length, 11);
  assert.deepEqual(platformProcessEnv({}, { inheritProxy: true }), {});
});

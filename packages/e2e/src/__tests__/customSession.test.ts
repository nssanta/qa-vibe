import assert from "node:assert/strict";
import { test } from "node:test";
import { customAuthMode, customStorageState } from "../customSession";

test("custom storage defaults to a fresh empty context without a supplied path", () => {
  for (const env of [
    {},
    { QA_CUSTOM_STORAGE_STATE: "" },
    { QA_CUSTOM_STORAGE_STATE: "  " },
  ]) {
    assert.deepEqual(customStorageState(env), { cookies: [], origins: [] });
    assert.equal(customAuthMode(env), "guest");
  }
  assert.notEqual(customStorageState({}), customStorageState({}));
});

test("custom storage accepts only its explicit snapshot override", () => {
  assert.equal(
    customStorageState({ QA_CUSTOM_STORAGE_STATE: " /tmp/selected.json " }),
    "/tmp/selected.json",
  );
  assert.deepEqual(
    customStorageState({ QA_AUTH_STORAGE_STATE: "/tmp/unrelated-user.json" }),
    { cookies: [], origins: [] },
  );
});

test("explicit custom auth mode wins independently of snapshot filename", () => {
  assert.equal(
    customAuthMode({
      QA_CUSTOM_AUTH_MODE: "guest",
      QA_CUSTOM_STORAGE_STATE: "/tmp/user.json",
    }),
    "guest",
  );
  assert.equal(
    customAuthMode({
      QA_CUSTOM_AUTH_MODE: "login",
      QA_CUSTOM_STORAGE_STATE: "/tmp/guest.json",
    }),
    "login",
  );
  assert.equal(customAuthMode({ QA_CUSTOM_AUTH_MODE: " guest " }), "guest");
  assert.deepEqual(
    customStorageState({
      QA_CUSTOM_AUTH_MODE: "guest",
      QA_CUSTOM_STORAGE_STATE: "/tmp/poisoned-user.json",
    }),
    { cookies: [], origins: [] },
  );
});

test("login mode requires an explicit snapshot rather than falsely reporting login", () => {
  for (const QA_CUSTOM_STORAGE_STATE of [undefined, "", "  "]) {
    const env = { QA_CUSTOM_AUTH_MODE: "login", QA_CUSTOM_STORAGE_STATE };
    assert.throws(() => customAuthMode(env), /QA_CUSTOM_STORAGE_STATE/);
    assert.throws(() => customStorageState(env), /QA_CUSTOM_STORAGE_STATE/);
  }
});

test("manual custom mode uses supplied snapshot presence, not ambient state or filenames", () => {
  for (const path of [
    "/tmp/guest.json",
    "/tmp/user.json",
    "/tmp/selected.json",
  ]) {
    assert.equal(customAuthMode({ QA_CUSTOM_STORAGE_STATE: path }), "login");
  }
  assert.equal(
    customAuthMode({ QA_AUTH_STORAGE_STATE: "/tmp/user.json" }),
    "guest",
  );
});

test("invalid explicit custom auth mode fails rather than guessing", () => {
  assert.throws(
    () => customAuthMode({ QA_CUSTOM_AUTH_MODE: "admin" }),
    /QA_CUSTOM_AUTH_MODE/,
  );
});

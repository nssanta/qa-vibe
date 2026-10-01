/**
 * Юнит-тесты валидации тела `PUT .../log-source`
 * (`observability/validateLogSourceConfig.ts`, задача #42).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateLogSourceConfig } from "../observability/validateLogSourceConfig.js";

test("validateLogSourceConfig: не объект → ошибка", () => {
  const res = validateLogSourceConfig("nope");
  assert.equal(res.ok, false);
});

test("validateLogSourceConfig: provider отсутствует/неизвестен → ошибка", () => {
  assert.equal(validateLogSourceConfig({}).ok, false);
  assert.equal(validateLogSourceConfig({ provider: "splunk" }).ok, false);
});

test("validateLogSourceConfig: provider=none — без прочих полей ок", () => {
  const res = validateLogSourceConfig({ provider: "none" });
  assert.deepEqual(res, { ok: true, config: { provider: "none" } });
});

test("validateLogSourceConfig: provider=grafana-loki без обязательных полей → ошибка", () => {
  const res = validateLogSourceConfig({
    provider: "grafana-loki",
    url: "https://g",
  });
  assert.equal(res.ok, false);
});

test("validateLogSourceConfig: provider=grafana-loki с полным набором полей → ок", () => {
  const res = validateLogSourceConfig({
    provider: "grafana-loki",
    url: "https://g",
    user: "u",
    password: "p",
    datasourceUid: "uid",
    serviceLabel: "job",
    gatewayContainer: "api-gateway",
    extraLabels: { namespace: "qa" },
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.config, {
      provider: "grafana-loki",
      url: "https://g",
      user: "u",
      password: "p",
      datasourceUid: "uid",
      serviceLabel: "job",
      gatewayContainer: "api-gateway",
      extraLabels: { namespace: "qa" },
    });
  }
});

test("validateLogSourceConfig: provider=loki без url → ошибка; с url — ок (user/password опциональны)", () => {
  assert.equal(validateLogSourceConfig({ provider: "loki" }).ok, false);
  const res = validateLogSourceConfig({
    provider: "loki",
    url: "http://loki.internal:3100",
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.config, {
      provider: "loki",
      url: "http://loki.internal:3100",
    });
  }
});

test("validateLogSourceConfig: extraLabels с нестроковым значением → ошибка", () => {
  const res = validateLogSourceConfig({
    provider: "loki",
    url: "http://loki",
    extraLabels: { namespace: 5 },
  });
  assert.equal(res.ok, false);
});

test("validateLogSourceConfig: extraLabels не объект → ошибка", () => {
  const res = validateLogSourceConfig({
    provider: "loki",
    url: "http://loki",
    extraLabels: "nope",
  });
  assert.equal(res.ok, false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalSessionCaptureGuide } from "../components/LocalSessionCaptureGuide";

test("manual capture guide requires explicit confirmation and separate Vault import", () => {
  const html = renderToStaticMarkup(createElement(LocalSessionCaptureGuide));
  assert.match(html, /SAVE/);
  assert.match(html, /Enter/);
  assert.match(html, /автоматической отправки в Vault нет/);
  assert.match(html, /Ctrl\+C/);
  assert.match(html, /Импорт cookie/);
});

test("manual capture guide documents generic URL, output, readiness and timeout settings", () => {
  const html = renderToStaticMarkup(createElement(LocalSessionCaptureGuide));
  for (const name of [
    "QA_CAPTURE_URL",
    "E2E_BASE_URL",
    "WEB_URL",
    "QA_CAPTURE_OUT",
    "QA_CAPTURE_READY_SELECTOR",
    "QA_CAPTURE_TIMEOUT_MS",
    ".auth/session.json",
  ]) {
    assert.ok(html.includes(name), name);
  }
});

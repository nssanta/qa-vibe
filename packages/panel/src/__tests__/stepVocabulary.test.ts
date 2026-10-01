import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_TEMPLATES } from "../../../catalog/src/steps";
import { STEP_GLYPH, STEP_TYPE_LABEL, validateDraftStep } from "../steps";

test("step labels and glyphs cover only the supported generic vocabulary", () => {
  const supported = STEP_TEMPLATES.map((step) => step.type).sort();
  assert.deepEqual(Object.keys(STEP_TYPE_LABEL).sort(), supported);
  assert.deepEqual(Object.keys(STEP_GLYPH).sort(), supported);
});

test("an unavailable step remains invalid instead of becoming an executable draft", () => {
  assert.deepEqual(validateDraftStep({ type: "unknown_action" }, undefined), [
    "Неизвестный тип шага «unknown_action».",
  ]);
});

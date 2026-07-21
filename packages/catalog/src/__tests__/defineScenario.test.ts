/** Юнит-тесты `defineScenario()` и схемы `ScenarioMetaSchema`. */

import { test } from "node:test";
import assert from "node:assert/strict";

import { defineScenario } from "../defineScenario.js";
import type { ScenarioMetaInput } from "../schema.js";

/** Минимально-валидный вход сценария. */
function baseInput(
  overrides: Partial<ScenarioMetaInput> = {},
): ScenarioMetaInput {
  return {
    id: "web.chat.smoke",
    title: "Смоук чата",
    kind: "auto",
    suites: ["smoke"],
    platforms: ["chromium"],
    checks: [{ text: "Ответ ассистента приходит" }],
    ...overrides,
  };
}

test("применяет дефолты для необязательных полей", () => {
  const meta = defineScenario(baseInput());
  assert.deepEqual(meta.requires, []);
  assert.deepEqual(meta.relatedServices, []);
  assert.equal(meta.destructive, false);
  assert.deepEqual(meta.envPolicy, { dev: "full", prod: "full" });
});

test("llmChecks: strict по умолчанию false (advisory)", () => {
  const meta = defineScenario(
    baseInput({ llmChecks: [{ rubric: "Ответ по теме" }] }),
  );
  assert.equal(meta.llmChecks?.[0]?.strict, false);
});

test("сохраняет явно заданный envPolicy", () => {
  const meta = defineScenario(baseInput({ envPolicy: { prod: "skip" } }));
  assert.deepEqual(meta.envPolicy, { prod: "skip" });
});

test("возвращает замороженный объект", () => {
  const meta = defineScenario(baseInput());
  assert.ok(Object.isFrozen(meta));
  assert.throws(() => {
    // Мутация замороженного объекта должна бросать в strict-режиме.
    (meta as { id: string }).id = "other";
  });
});

test("принимает произвольные suites и manual-платформы", () => {
  const meta = defineScenario(
    baseInput({
      kind: "manual",
      suites: ["manual", "custom-suite"],
      platforms: ["ios-safari-real"],
    }),
  );
  assert.deepEqual(meta.suites, ["manual", "custom-suite"]);
  assert.deepEqual(meta.platforms, ["ios-safari-real"]);
});

test("отвергает невалидный id и включает id в сообщение об ошибке", () => {
  assert.throws(
    () => defineScenario(baseInput({ id: "Web Chat Smoke" })),
    /Web Chat Smoke/,
  );
});

test("отвергает id с ведущим/замыкающим разделителем", () => {
  assert.throws(() => defineScenario(baseInput({ id: "-web" })));
  assert.throws(() => defineScenario(baseInput({ id: "web." })));
});

test("принимает валидные id (kebab и dot)", () => {
  assert.equal(defineScenario(baseInput({ id: "a" })).id, "a");
  assert.equal(
    defineScenario(baseInput({ id: "web-chat.smoke-1" })).id,
    "web-chat.smoke-1",
  );
});

test("требует минимум одну проверку", () => {
  assert.throws(() => defineScenario(baseInput({ checks: [] })));
});

test("требует минимум один suite", () => {
  assert.throws(() => defineScenario(baseInput({ suites: [] })));
});

test("отвергает неизвестный kind", () => {
  assert.throws(() =>
    // @ts-expect-error намеренно невалидный kind
    defineScenario(baseInput({ kind: "automatic" })),
  );
});

test("hitl принимает валидную спецификацию", () => {
  const meta = defineScenario(
    baseInput({
      kind: "semi",
      hitl: {
        kind: "otp-email",
        prompt: "Введите код из письма",
        timeoutMs: 60000,
      },
    }),
  );
  assert.equal(meta.hitl?.kind, "otp-email");
});

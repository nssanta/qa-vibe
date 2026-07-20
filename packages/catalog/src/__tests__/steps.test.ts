/** Юнит-тесты схем шаблонных шагов и валидации кастомных сценариев. */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  StepSchema,
  StepsSchema,
  STEP_TEMPLATES,
  describeStep,
} from "../steps.js";
import {
  CustomScenarioInputSchema,
  CustomScenarioFileSchema,
} from "../customScenario.js";

test("StepSchema: валидный open_page проходит", () => {
  const r = StepSchema.safeParse({ type: "open_page", path: "/chat" });
  assert.equal(r.success, true);
});

test("StepSchema: неизвестный type отклоняется (белый список)", () => {
  const r = StepSchema.safeParse({ type: "eval", code: "alert(1)" });
  assert.equal(r.success, false);
});

test("StepSchema: element_visible требует ровно один из selector|text", () => {
  assert.equal(
    StepSchema.safeParse({ type: "element_visible", name: "n" }).success,
    false,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "element_visible",
      name: "n",
      selector: "#a",
      text: "b",
    }).success,
    false,
  );
  assert.equal(
    StepSchema.safeParse({ type: "element_visible", name: "n", selector: "#a" })
      .success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "element_visible", name: "n", text: "Войти" })
      .success,
    true,
  );
});

test("StepSchema: click с обоими selector+text отклоняется", () => {
  const r = StepSchema.safeParse({
    type: "click",
    name: "n",
    selector: "#a",
    text: "b",
  });
  assert.equal(r.success, false);
});

test("StepSchema: wait ограничен 10 секундами", () => {
  assert.equal(
    StepSchema.safeParse({ type: "wait", seconds: 5 }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "wait", seconds: 11 }).success,
    false,
  );
});

test("StepSchema: chat_expect_reply с containsAny/minLength", () => {
  assert.equal(
    StepSchema.safeParse({
      type: "chat_expect_reply",
      containsAny: ["4"],
      minLength: 1,
    }).success,
    true,
  );
});

test("StepsSchema: пустой массив шагов отклоняется", () => {
  assert.equal(StepsSchema.safeParse([]).success, false);
});

test("STEP_TEMPLATES: покрывают все type из StepSchema", () => {
  const templateTypes = new Set(STEP_TEMPLATES.map((t) => t.type));
  const knownTypes = [
    "open_page",
    "element_visible",
    "click",
    "fill",
    "expect_text",
    "expect_no_errors",
    "chat_ask",
    "chat_expect_reply",
    "wait",
  ];
  for (const t of knownTypes) assert.equal(templateTypes.has(t as never), true);
  assert.equal(templateTypes.size, knownTypes.length);
});

test("describeStep: даёт человекочитаемое описание", () => {
  assert.match(describeStep({ type: "wait", seconds: 2 }), /wait: 2s/);
  assert.match(
    describeStep({ type: "click", name: "Кнопка", selector: "#b" }),
    /click: Кнопка/,
  );
});

test("CustomScenarioInputSchema: дефолтит suites и envPolicy", () => {
  const r = CustomScenarioInputSchema.safeParse({
    title: "Тест",
    steps: [{ type: "open_page", path: "/chat" }],
  });
  assert.equal(r.success, true);
  if (r.success) {
    assert.deepEqual(r.data.suites, ["custom"]);
    assert.equal(r.data.envPolicy.dev, "full");
  }
});

test("CustomScenarioInputSchema: без title отклоняется", () => {
  const r = CustomScenarioInputSchema.safeParse({
    steps: [{ type: "open_page", path: "/chat" }],
  });
  assert.equal(r.success, false);
});

test("CustomScenarioFileSchema: массив записей id/title/steps", () => {
  const r = CustomScenarioFileSchema.safeParse([
    {
      id: "custom.demo",
      title: "Demo",
      steps: [{ type: "open_page", path: "/chat" }],
    },
  ]);
  assert.equal(r.success, true);
});

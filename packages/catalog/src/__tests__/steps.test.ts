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

test("StepSchema: select_model требует непустой model", () => {
  assert.equal(
    StepSchema.safeParse({ type: "select_model", model: "Pro" }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "select_model", model: "" }).success,
    false,
  );
  assert.equal(StepSchema.safeParse({ type: "select_model" }).success, false);
});

test("StepSchema: expect_download требует extension, minSize опционален и неотрицателен", () => {
  assert.equal(
    StepSchema.safeParse({ type: "expect_download", extension: ".xlsx" })
      .success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "expect_download",
      extension: ".xlsx",
      minSize: 100,
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "expect_download",
      extension: ".xlsx",
      minSize: -1,
    }).success,
    false,
  );
  assert.equal(
    StepSchema.safeParse({ type: "expect_download" }).success,
    false,
  );
});

test("StepSchema: upload_asset принимает только непрозрачный assetId и selector", () => {
  assert.equal(
    StepSchema.safeParse({
      type: "upload_asset",
      assetId: "asset.fixture-red",
      selector: 'input[type="file"]',
      name: "Приложить fixture",
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "upload_asset",
      assetId: "",
      selector: 'input[type="file"]',
      name: "Приложить fixture",
    }).success,
    false,
  );
});

test("StepSchema: expect_image_output поддерживает детерминированную проверку цвета", () => {
  assert.equal(
    StepSchema.safeParse({
      type: "expect_image_output",
      selector: "img.result",
      name: "Новая картинка",
      expectedColor: "red",
      minColorRatio: 0.8,
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "expect_image_output",
      selector: "img.result",
      name: "Новая картинка",
      expectedColor: "violet",
    }).success,
    false,
  );
});

test("StepSchema: expect_single_window без параметров", () => {
  assert.equal(
    StepSchema.safeParse({ type: "expect_single_window" }).success,
    true,
  );
});

test("StepSchema: visual_check требует name, maxDiffRatio в 0..1", () => {
  assert.equal(
    StepSchema.safeParse({ type: "visual_check", name: "chat-empty" }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "visual_check",
      name: "chat-empty",
      maxDiffRatio: 0.1,
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "visual_check",
      name: "chat-empty",
      maxDiffRatio: 1.5,
    }).success,
    false,
  );
  assert.equal(StepSchema.safeParse({ type: "visual_check" }).success, false);
});

test("StepSchema: expect_not_frozen ограничен 10 секундами, seconds опционален", () => {
  assert.equal(
    StepSchema.safeParse({ type: "expect_not_frozen" }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "expect_not_frozen", seconds: 3 }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "expect_not_frozen", seconds: 11 }).success,
    false,
  );
});

test("StepSchema: eval_js требует непустой expression", () => {
  assert.equal(
    StepSchema.safeParse({ type: "eval_js", expression: "1 + 1" }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({ type: "eval_js", expression: "" }).success,
    false,
  );
  assert.equal(StepSchema.safeParse({ type: "eval_js" }).success, false);
});

test("StepSchema: eval_js принимает label/expectTruthy/expectEquals (любой JSON)", () => {
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "document.title",
      label: "Заголовок вкладки",
      expectTruthy: true,
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "1 + 1",
      expectEquals: 2,
    }).success,
    true,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "({ a: [1, 2], b: null })",
      expectEquals: { a: [1, 2], b: null },
    }).success,
    true,
  );
  // expectEquals допускает и явный null (отличается от отсутствия поля).
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "null",
      expectEquals: null,
    }).success,
    true,
  );
});

test("StepSchema: eval_js отклоняет невалидные типы expectTruthy/expectEquals", () => {
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "1",
      expectTruthy: "yes",
    }).success,
    false,
  );
  assert.equal(
    StepSchema.safeParse({
      type: "eval_js",
      expression: "1",
      // Функция — не JSON-значение, expectEquals её не принимает.
      expectEquals: () => 1,
    }).success,
    false,
  );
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
    "select_model",
    "expect_download",
    "expect_single_window",
    "visual_check",
    "expect_not_frozen",
    "reload_page",
    "press_key",
    "expect_url",
    "expect_hidden",
    "expect_count",
    "expect_attribute",
    "rename_chat",
    "delete_chat",
    "regenerate",
    "reply_message",
    "delete_message",
    "create_agent",
    "delete_agent",
    "upload_file",
    "upload_asset",
    "expect_image_output",
    "login_email_code",
    "logout",
    "eval_js",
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
  assert.match(
    describeStep({ type: "select_model", model: "Pro" }),
    /select_model: Pro/,
  );
  assert.match(
    describeStep({ type: "expect_download", extension: ".xlsx" }),
    /expect_download.*\.xlsx/,
  );
  assert.match(
    describeStep({ type: "expect_single_window" }),
    /expect_single_window/,
  );
  assert.match(
    describeStep({ type: "visual_check", name: "chat-empty" }),
    /visual_check: chat-empty/,
  );
  assert.match(
    describeStep({ type: "expect_not_frozen" }),
    /expect_not_frozen: 2s/,
  );
  assert.match(
    describeStep({ type: "eval_js", expression: "document.title" }),
    /eval_js: document\.title/,
  );
  assert.match(
    describeStep({
      type: "eval_js",
      expression: "document.title",
      label: "Заголовок вкладки",
    }),
    /eval_js: Заголовок вкладки/,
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

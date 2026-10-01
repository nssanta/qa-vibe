/**
 * Юнит-тесты чистой логики шага `eval_js` (`../templates/evalJs`).
 *
 * Без браузера: `page.evaluate` здесь не участвует — только таймаут-обёртка,
 * усечение результата для отчёта и проверка expectTruthy/expectEquals.
 * Запуск: `npm run test:unit --workspace @qa/e2e`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assertEvalResult,
  describeEvalResult,
  withTimeout,
  EVAL_RESULT_MAX_CHARS,
} from "../templates/evalJs";

// ── describeEvalResult ──────────────────────────────────────────────────────

test("describeEvalResult: короткое значение возвращается как есть (JSON)", () => {
  assert.equal(describeEvalResult(42), "42");
  assert.equal(describeEvalResult("привет"), '"привет"');
  assert.equal(describeEvalResult(true), "true");
  assert.equal(describeEvalResult(null), "null");
  assert.equal(
    describeEvalResult({ a: [1, 2], b: null }),
    '{"a":[1,2],"b":null}',
  );
});

test("describeEvalResult: undefined (void-выражение) сериализуется как строка «undefined»", () => {
  assert.equal(describeEvalResult(undefined), "undefined");
});

test("describeEvalResult: длинное значение усекается с пометкой длины", () => {
  const long = "x".repeat(EVAL_RESULT_MAX_CHARS + 500);
  const out = describeEvalResult(long);
  // JSON.stringify оборачивает строку в кавычки — усечение считается уже от JSON.
  assert.ok(
    out.length < long.length + 2,
    "результат должен быть короче исходного JSON",
  );
  assert.match(out, /… \(усечено, всего \d+ симв\.\)$/);
});

test("describeEvalResult: значение ровно на границе НЕ усекается", () => {
  const exact = "x".repeat(EVAL_RESULT_MAX_CHARS - 2); // -2 под кавычки JSON
  const json = JSON.stringify(exact);
  assert.equal(json.length, EVAL_RESULT_MAX_CHARS);
  assert.equal(describeEvalResult(exact), json);
});

test("describeEvalResult: круговая ссылка не бросает исключение (фолбэк на String)", () => {
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  assert.doesNotThrow(() => describeEvalResult(circular));
});

// ── assertEvalResult ─────────────────────────────────────────────────────────

test("assertEvalResult: ни expectTruthy, ни expectEquals не заданы — всегда ok (action/probe)", () => {
  assert.deepEqual(assertEvalResult({}, 0), { ok: true, message: "" });
  assert.deepEqual(assertEvalResult({}, null), { ok: true, message: "" });
  assert.deepEqual(assertEvalResult({}, { any: "thing" }), {
    ok: true,
    message: "",
  });
});

test("assertEvalResult: expectTruthy=true — truthy-результат проходит", () => {
  for (const v of [1, "a", true, {}, [], -1]) {
    assert.equal(assertEvalResult({ expectTruthy: true }, v).ok, true);
  }
});

test("assertEvalResult: expectTruthy=true — falsy-результат падает с сообщением", () => {
  for (const v of [0, "", false, null, undefined, NaN]) {
    const r = assertEvalResult({ expectTruthy: true }, v);
    assert.equal(r.ok, false);
    assert.match(r.message, /expectTruthy/);
  }
});

test("assertEvalResult: expectTruthy=false — проверка не применяется (не задан)", () => {
  // Контракт: expectTruthy — «если true → падает, если не truthy». false ведёт
  // себя как «не задано» (нет положительного требования truthy).
  assert.deepEqual(assertEvalResult({ expectTruthy: false }, 0), {
    ok: true,
    message: "",
  });
});

test("assertEvalResult: expectEquals — примитив и составное значение (глубокое сравнение)", () => {
  assert.equal(assertEvalResult({ expectEquals: 2 }, 2).ok, true);
  assert.equal(assertEvalResult({ expectEquals: 2 }, 3).ok, false);
  assert.equal(
    assertEvalResult(
      { expectEquals: { a: [1, 2], b: null } },
      { a: [1, 2], b: null },
    ).ok,
    true,
  );
  assert.equal(
    assertEvalResult({ expectEquals: { a: [1, 2] } }, { a: [1, 3] }).ok,
    false,
  );
});

test("assertEvalResult: expectEquals=null отличается от result=undefined", () => {
  const r = assertEvalResult({ expectEquals: null }, undefined);
  assert.equal(r.ok, false);
  assert.match(r.message, /expectEquals/);
});

test("assertEvalResult: expectTruthy и expectEquals заданы одновременно — проверяются оба", () => {
  // Оба проходят.
  assert.equal(
    assertEvalResult({ expectTruthy: true, expectEquals: 5 }, 5).ok,
    true,
  );
  // Truthy проходит, equals — нет.
  const onlyEqualsFails = assertEvalResult(
    { expectTruthy: true, expectEquals: 5 },
    6,
  );
  assert.equal(onlyEqualsFails.ok, false);
  assert.match(onlyEqualsFails.message, /expectEquals/);
  assert.doesNotMatch(onlyEqualsFails.message, /expectTruthy/);

  // Оба падают — сообщение содержит обе причины.
  const bothFail = assertEvalResult({ expectTruthy: true, expectEquals: 5 }, 0);
  assert.equal(bothFail.ok, false);
  assert.match(bothFail.message, /expectTruthy/);
  assert.match(bothFail.message, /expectEquals/);
});

// ── withTimeout ──────────────────────────────────────────────────────────────

test("withTimeout: промис, решившийся раньше бюджета — возвращает значение", async () => {
  const fast = new Promise<string>((resolve) =>
    setTimeout(() => resolve("готово"), 5),
  );
  const result = await withTimeout(fast, 200, "не должно сработать");
  assert.equal(result, "готово");
});

test("withTimeout: промис не успевает — реджект с текстом таймаута", async () => {
  const slow = new Promise<string>((resolve) =>
    setTimeout(() => resolve("поздно"), 200),
  );
  await assert.rejects(
    withTimeout(slow, 5, "eval_js не уложился в таймаут"),
    /eval_js не уложился в таймаут/,
  );
});

test("withTimeout: исходный промис реджектится раньше таймаута — пробрасывается исходная ошибка", async () => {
  const boom = new Error("исходная ошибка");
  const failing = new Promise<string>((_resolve, reject) =>
    setTimeout(() => reject(boom), 5),
  );
  await assert.rejects(
    withTimeout(failing, 200, "таймаут"),
    (err) => err === boom,
  );
});

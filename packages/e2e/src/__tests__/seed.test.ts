import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Int32 } from "mongodb";

import { buildUserDocument } from "../domains/maracuya/tiers/seed/mongoUsers";
import {
  buildCreditBody,
  creditErrorMessage,
} from "../domains/maracuya/tiers/seed/credits";
import { parseSetCookie } from "../domains/maracuya/tiers/seed/login";
import {
  buildSetSubscriptionBody,
  setSubscriptionErrorMessage,
} from "../domains/maracuya/tiers/seed/subscription";

// Юниты покрывают только чистые построители/парсеры. Сетевые вызовы и живая
// Mongo сюда не входят (это отдельные интеграционные тесты).

test("buildUserDocument: поля и дефолты совпадают с Go-эталоном", () => {
  const now = new Date("2026-07-17T00:00:00.000Z");
  const doc = buildUserDocument({
    email: "e2e@example.ru",
    passwordHash: "$2a$10$hashhashhashhashhashhh",
    now,
  });

  assert.equal(doc.email, "e2e@example.ru");
  assert.equal(doc.password_hash, "$2a$10$hashhashhashhashhashhh");
  // role хранится как bson Int32 (NumberInt(1) в Go), а не как double.
  assert.ok(doc.role instanceof Int32, "role должен быть Int32");
  assert.equal(doc.role.valueOf(), 1);
  assert.equal(doc.is_active, true);
  assert.equal(doc.is_email_verified, true);
  assert.equal(doc.is_first_time, false);
  assert.equal(doc.created_at, now);
  assert.equal(doc.updated_at, now);
  // Имя не входит в схему шлюза — по умолчанию его нет.
  assert.equal("name" in doc, false);
  // Никаких лишних ключей сверх Go-эталона.
  assert.deepEqual(Object.keys(doc).sort(), [
    "created_at",
    "email",
    "is_active",
    "is_email_verified",
    "is_first_time",
    "password_hash",
    "role",
    "updated_at",
  ]);
});

test("buildUserDocument: имя добавляется только если передано", () => {
  const withName = buildUserDocument({
    email: "e2e@example.ru",
    passwordHash: "h",
    name: "Tester",
  });
  assert.equal(withName.name, "Tester");

  const emptyName = buildUserDocument({
    email: "e2e@example.ru",
    passwordHash: "h",
    name: "",
  });
  assert.equal("name" in emptyName, false);
});

test("buildCreditBody: тело 1-в-1 с Go-эталоном", () => {
  const body = buildCreditBody({
    userId: "user-123",
    amount: 5000,
    currency: "RUB",
    now: 1_700_000_000_000,
  });
  assert.deepEqual(body, {
    operation_id: "e2e-seed-RUB-user-123-1700000000000",
    amount: 5000,
    currency: "RUB",
    reason: "welcome_bonus",
  });
});

test("buildCreditBody: явный operationId и reason переопределяют дефолты", () => {
  const body = buildCreditBody({
    userId: "u1",
    amount: 10,
    currency: "GT",
    operationId: "fixed-op",
    reason: "topup",
  });
  assert.equal(body.operation_id, "fixed-op");
  assert.equal(body.reason, "topup");
});

test("buildCreditBody: валюта разводит operationId для GT и RUB в один момент", () => {
  const gt = buildCreditBody({
    userId: "u",
    amount: 1,
    currency: "GT",
    now: 1,
  });
  const rub = buildCreditBody({
    userId: "u",
    amount: 1,
    currency: "RUB",
    now: 1,
  });
  assert.notEqual(gt.operation_id, rub.operation_id);
});

test("creditErrorMessage: включает статус и тело", () => {
  const msg = creditErrorMessage(402, "INSUFFICIENT_FUNDS");
  assert.equal(msg, "seed/creditBalance: status=402 body=INSUFFICIENT_FUNDS");
});

test("parseSetCookie: разбирает имя/значение и атрибуты", () => {
  const cookie = parseSetCookie(
    "maracuya_session=abc123; Path=/; HttpOnly; Secure; SameSite=None; Domain=maracuya.ru",
    "fallback.example",
  );
  assert.ok(cookie);
  assert.equal(cookie.name, "maracuya_session");
  assert.equal(cookie.value, "abc123");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, "None");
  // Domain из строки нормализуется в вид с ведущей точкой.
  assert.equal(cookie.domain, ".maracuya.ru");
});

test("parseSetCookie: без Domain берёт fallbackDomain", () => {
  const cookie = parseSetCookie("sid=xyz; Path=/", "api.maracuya.ru");
  assert.ok(cookie);
  assert.equal(cookie.domain, "api.maracuya.ru");
  assert.equal(cookie.sameSite, "Lax");
});

test("parseSetCookie: невалидная строка -> null", () => {
  assert.equal(parseSetCookie("", "d"), null);
  assert.equal(parseSetCookie("novalue", "d"), null);
});

test("buildSetSubscriptionBody: форма тела 1-в-1 с Go-эталоном", () => {
  const end = new Date("2036-07-22T00:00:00.000Z");
  const body = buildSetSubscriptionBody("plus", end);
  assert.deepEqual(body, {
    plan: "plus",
    set_by: "qa-e2e-seed",
    current_period_end: "2036-07-22T00:00:00.000Z",
  });
});

test("buildSetSubscriptionBody: без явной даты подставляет far future (>1 года вперёд)", () => {
  const body = buildSetSubscriptionBody("pro");
  const end = new Date(body.current_period_end as string);
  const inOneYear = new Date();
  inOneYear.setFullYear(inOneYear.getFullYear() + 1);
  assert.ok(
    end.getTime() > inOneYear.getTime(),
    "дата должна быть далеко в будущем",
  );
});

test("setSubscriptionErrorMessage: включает статус и тело", () => {
  const msg = setSubscriptionErrorMessage(400, "invalid plan");
  assert.equal(msg, "seed/setSubscription: status=400 body=invalid plan");
});

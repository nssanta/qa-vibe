import { test } from "node:test";
import assert from "node:assert/strict";
import type { Store } from "../store/mongo.js";
import { HitlBroker } from "../hitl/broker.js";
import { FakeCollection } from "./fakeMongo.js";

/** Собирает брокер поверх in-memory коллекции (без реального Mongo). */
function makeBroker(defaultTimeoutMs = 60_000): {
  broker: HitlBroker;
  col: FakeCollection;
} {
  const col = new FakeCollection();
  const store = { hitlPrompts: col } as unknown as Store;
  return { broker: new HitlBroker(store, defaultTimeoutMs), col };
}

test("hitl: create ставит pending с будущим expiresAt", async () => {
  const { broker } = makeBroker(60_000);
  const before = Date.now();
  const doc = await broker.create({
    kind: "otp-email",
    prompt: "код?",
    runSeq: 7,
  });
  assert.equal(doc.status, "pending");
  assert.equal(doc.kind, "otp-email");
  assert.equal(doc.runSeq, 7);
  assert.ok(doc._id);
  assert.ok(doc.expiresAt.getTime() > before);
});

test("hitl: answer переводит pending в answered, повтор — false", async () => {
  const { broker } = makeBroker();
  const doc = await broker.create({ kind: "confirm", prompt: "ok?" });
  const id = String(doc._id);

  const first = await broker.answer(id, "yes", "operator-1");
  assert.equal(first, true);
  const got = await broker.get(id);
  assert.equal(got?.status, "answered");
  assert.equal(got?.answer, "yes");
  assert.equal(got?.answeredBy, "operator-1");

  // Повторный ответ по уже отвеченному промпту не проходит.
  const second = await broker.answer(id, "no");
  assert.equal(second, false);
});

test("hitl: answer/get с невалидным id безопасны", async () => {
  const { broker } = makeBroker();
  assert.equal(await broker.answer("not-an-objectid", "x"), false);
  assert.equal(await broker.get("not-an-objectid"), null);
});

test("hitl: listPending возвращает только ожидающие", async () => {
  const { broker } = makeBroker();
  const a = await broker.create({ kind: "otp-sms", prompt: "a" });
  await broker.create({ kind: "otp-sms", prompt: "b" });
  await broker.answer(String(a._id), "done");

  const pending = await broker.listPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.prompt, "b");
});

test("hitl: expireStale переводит просроченные pending в expired", async () => {
  const { broker } = makeBroker(10_000);
  await broker.create({ kind: "manual-check", prompt: "проверь" });
  // Просрочка через час относительно now.
  const future = new Date(Date.now() + 3_600_000);
  const n = await broker.expireStale(future);
  assert.equal(n, 1);
  const pending = await broker.listPending();
  assert.equal(pending.length, 0);
});

test("hitl: get лениво помечает просроченный pending как expired", async () => {
  const { broker, col } = makeBroker();
  const doc = await broker.create({ kind: "credential", prompt: "логин?" });
  const id = String(doc._id);
  // Сдвигаем срок в прошлое напрямую в хранилище.
  const stored = col.docs[0];
  assert.ok(stored);
  stored.expiresAt = new Date(Date.now() - 1000);

  const got = await broker.get(id);
  assert.equal(got?.status, "expired");
  // Изменение персистится.
  assert.equal(col.docs[0]?.status, "expired");
});

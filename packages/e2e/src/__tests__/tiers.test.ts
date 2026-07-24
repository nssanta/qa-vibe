import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  isPaidTier,
  MODAL_TITLE,
  PAID_TIERS,
  TIER_EXPECTATIONS,
} from "../domains/maracuya/tiers";

test("isPaidTier: распознаёт только 4 платных тарифа", () => {
  for (const tier of PAID_TIERS) {
    assert.ok(isPaidTier(tier), `${tier} должен быть платным тарифом`);
  }
  assert.equal(isPaidTier("guest"), false);
  assert.equal(isPaidTier("enterprise"), false);
});

test("TIER_EXPECTATIONS: заголовки гейтов согласованы с MODAL_TITLE", () => {
  for (const tier of PAID_TIERS) {
    const exp = TIER_EXPECTATIONS[tier];
    assert.ok(
      exp.plusModelGateTitle === null ||
        exp.plusModelGateTitle === MODAL_TITLE.featurePlus,
      `${tier}.plusModelGateTitle должен быть null или MODAL_TITLE.featurePlus`,
    );
    assert.ok(
      exp.proModelGateTitle === null ||
        exp.proModelGateTitle === MODAL_TITLE.featurePro,
      `${tier}.proModelGateTitle должен быть null или MODAL_TITLE.featurePro`,
    );
  }
});

test("TIER_EXPECTATIONS: доступ к классам моделей монотонно растёт по тарифу", () => {
  assert.deepEqual(TIER_EXPECTATIONS.free.allowedModelTiers, ["base"]);
  assert.deepEqual(TIER_EXPECTATIONS.air.allowedModelTiers, ["base"]);
  assert.deepEqual(TIER_EXPECTATIONS.plus.allowedModelTiers, ["base", "plus"]);
  assert.deepEqual(TIER_EXPECTATIONS.pro.allowedModelTiers, [
    "base",
    "plus",
    "pro",
  ]);
});

test("TIER_EXPECTATIONS: только Pro открывает базу знаний, только Plus+ — личный API-ключ", () => {
  assert.equal(TIER_EXPECTATIONS.free.knowledgeBaseAllowed, false);
  assert.equal(TIER_EXPECTATIONS.air.knowledgeBaseAllowed, false);
  assert.equal(TIER_EXPECTATIONS.plus.knowledgeBaseAllowed, false);
  assert.equal(TIER_EXPECTATIONS.pro.knowledgeBaseAllowed, true);

  assert.equal(TIER_EXPECTATIONS.free.customApiKeyAllowed, false);
  assert.equal(TIER_EXPECTATIONS.air.customApiKeyAllowed, false);
  assert.equal(TIER_EXPECTATIONS.plus.customApiKeyAllowed, true);
  assert.equal(TIER_EXPECTATIONS.pro.customApiKeyAllowed, true);
});

test("TIER_EXPECTATIONS: plan совпадает с ключом матрицы", () => {
  for (const tier of PAID_TIERS) {
    assert.equal(TIER_EXPECTATIONS[tier].plan, tier);
  }
});

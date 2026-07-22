/** Мета сценария: API-проверка соответствия предсеянного аккаунта заявленному тарифу. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "tiers.entitlements",
  title: "Тарифы · API · аккаунт реально на своём тарифе",
  description:
    "Дешёвая детерминированная предпосылка для остального набора tests/tiers: " +
    "GET /payments/user/subscription должен вернуть план, совпадающий с тарифом " +
    "проекта (web-free/air/plus/pro), и сессия не должна резолвиться в гостя " +
    "(GET /users/me). Не тратит ничего — только чтение API через гейтвей.",
  kind: "auto",
  suites: ["tiers", "daily"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "full" },
  destructive: false,
  relatedServices: ["api-gateway", "calculation-service"],
  checks: [
    {
      text: "GET /payments/user/subscription → `plan` совпадает с ожидаемым по TIER_EXPECTATIONS[tier].plan.",
    },
    {
      text: "GET /users/me (private) → роль сессии не `guest`.",
    },
  ],
  tags: ["tiers", "api", "billing"],
});

/** Мета сценария: явная проверка авторизации тарифной сессии по каждому плану. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "auth.tariff-session",
  title: "Auth · тарифы · сессия поднята и план верный",
  description:
    "Явная проверка самого механизма авторизации тарифной сессии — в отличие " +
    "от tiers.entitlements/tiers.gating (которые проверяют API-контракт и " +
    "UI-гейты на УЖЕ готовой сессии одного тарифа, зависящего от того, каким " +
    "проектом (web-free/air/plus/pro) запущен спек), этот сценарий сам " +
    "перебирает все 4 предсеянных тарифа (free/air/plus/pro) в одном прогоне: " +
    "поднимает browser-контекст на storageState.tiers[tier] и проверяет, что " +
    "(а) сессия резолвится в реального пользователя (GET /users/me, роль не " +
    "guest) и (б) план соответствует тарифу (GET /payments/user/subscription). " +
    "Тариф без предсеянной сессии (capabilities().tiers[tier] === false) " +
    "самоскипается по одному — как в существующих tests/tiers/*.",
  kind: "auto",
  suites: ["auth-methods"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "full" },
  destructive: false,
  relatedServices: ["api-gateway", "calculation-service"],
  checks: [
    {
      text: "Тариф free: сессия не гостевая (GET /users/me) и план = free (GET /payments/user/subscription); самоскип, если сессия тарифа не предсеяна.",
    },
    {
      text: "Тариф air: сессия не гостевая и план = air; самоскип, если сессия тарифа не предсеяна.",
    },
    {
      text: "Тариф plus: сессия не гостевая и план = plus; самоскип, если сессия тарифа не предсеяна.",
    },
    {
      text: "Тариф pro: сессия не гостевая и план = pro; самоскип, если сессия тарифа не предсеяна.",
    },
  ],
  tags: ["tiers", "auth", "auth-methods", "api", "billing"],
});

/** Мета сценария: доступ к созданию приватных (личных) агентов по тарифу. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "tiers.private-bots",
  title: "Тарифы · UI · доступ к приватным агентам",
  description:
    "TIER_EXPECTATIONS[tier].privateBotsAllowed — единственная возможность, " +
    "отличающая Air от Free (оба на классе моделей base). На air/plus/pro пункт " +
    "«Новый агент» должен открывать настоящую форму создания (поле имени " +
    "агента, диалог CreateAgent) — не сохраняем, чтобы не оставлять агента " +
    "после теста. На Free — пункт либо скрыт, либо клик по нему гейтится " +
    "апгрейд-модалкой, но поле имени агента не должно стать доступным ни в " +
    "каком случае. Чистый UI — инференс не запускается, не тратит ничего.",
  kind: "auto",
  suites: ["tiers", "regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["bots-service", "calculation-service"],
  checks: [
    {
      text: "air/plus/pro: «Новый агент» открывает диалог создания с доступным полем имени агента.",
    },
    {
      text: "free: пункт «Новый агент» отсутствует, либо клик по нему не открывает форму (поле имени агента недоступно).",
    },
  ],
  tags: ["tiers", "agents", "billing", "ui"],
});

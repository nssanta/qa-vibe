/** Мета сценария: гейтинг доступа к моделям по тарифу (UI). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "tiers.gating",
  title: "Тарифы · UI · доступ к моделям plus/pro по тарифу",
  description:
    "Находит в живом каталоге /bots/list первого бота класса plus и pro и " +
    "проверяет реакцию переключателя моделей на тарифах, которым это должно " +
    "быть запрещено (модалка апгрейда с точным заголовком из limitModalContent.ts) " +
    "либо разрешено (модель выбирается и сообщение реально отправляется — эта " +
    "ветка требует --allow-spend, т.к. тратит реальный ответ модели). Если в " +
    "каталоге нет бота нужного класса — тест самоскипается (это находка про " +
    "состояние каталога, не про тестируемый механизм).",
  kind: "auto",
  suites: ["tiers", "regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: [
    "bots-service",
    "api-gateway",
    "calculation-service",
    "llm-orchestrator",
  ],
  checks: [
    {
      text: "Plus-класс модели: на free/air — модалка «Доступно в Plus и Pro»; на plus/pro — доступ разрешён (при --allow-spend).",
    },
    {
      text: "Pro-класс модели: на free/air/plus — модалка «Доступно только в Pro»; на pro — доступ разрешён (при --allow-spend).",
    },
  ],
  tags: ["tiers", "gating", "billing", "ui"],
});

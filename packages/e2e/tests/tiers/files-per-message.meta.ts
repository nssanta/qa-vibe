/** Мета сценария: лимит файлов на сообщение в чате, по тарифу. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "tiers.files-per-message",
  title: "Тарифы · UI · лимит файлов на сообщение",
  description:
    "Прикрепляет файлы к новому чату до квоты тарифа " +
    "(TIER_EXPECTATIONS[tier].filesPerMessage: free=1, air/plus/pro=5) — все они " +
    "должны приняться без гейта. На Free дополнительно проверяет, что файл сверх " +
    "квоты (cap+1) всплывает модалкой апгрейда «Лимит файлов достигнут» в момент " +
    "прикрепления; платные тарифы не гейтят лишнее вложение в композере " +
    "(проверено на живом проде) — их квота проверяется на бэкенде, поэтому для " +
    "них строгий тест ограничен приёмом полной квоты. Чистый UI: сообщение не " +
    "отправляется — не тратит ничего, не требует --allow-spend.",
  kind: "auto",
  suites: ["tiers", "regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["file-service", "bots-service", "calculation-service"],
  checks: [
    {
      text: "Прикрепление cap файлов (по тарифу) к новому чату проходит без модалки «Лимит файлов достигнут».",
    },
    {
      text: "Free: файл cap+1 (второй при cap=1) вызывает модалку «Лимит файлов достигнут» в момент прикрепления.",
    },
  ],
  tags: ["tiers", "files", "attachments", "ui"],
});

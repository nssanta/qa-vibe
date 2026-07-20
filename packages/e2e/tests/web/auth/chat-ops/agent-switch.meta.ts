/** Мета сценария: смена модели/агента залогиненным пользователем и отправка сообщения. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-agent-switch",
  title: "Веб · чат-операции · смена модели залогиненным пользователем",
  description:
    "В отличие от гостя (useGuestGuard блокирует выбор — см. chat-model-switcher.spec.ts), " +
    "залогиненный пользователь может реально сменить модель в диалоге «Change chat agent» " +
    "и продолжить чат на новой модели. Используем дешёвую модель «Air» (Maracuya Air, " +
    "самый дешёвый локальный тир — calculation-service catalog.go), затем короткую " +
    "реальную отправку (тратит квоту на dev).",
  kind: "auto",
  suites: ["regression", "daily"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["api-gateway", "bots-service", "llm-orchestrator"],
  checks: [
    {
      text: "Залогиненный пользователь открывает переключатель моделей и выбирает модель, отличную от текущей (Air) — тоггл в шапке чата обновляется на выбранную модель (без модалки входа «Войдите»).",
    },
    {
      text: "Отправка сообщения после смены модели доходит до ответа ассистента (ask-запрос 200 OK, генерация завершается, ответ не пуст).",
    },
  ],
  tags: ["web", "chat", "auth", "model-switcher", "chat-ops"],
});

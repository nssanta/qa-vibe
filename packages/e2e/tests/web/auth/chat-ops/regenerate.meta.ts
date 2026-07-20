/** Мета сценария: перегенерация ответа ассистента из экшенов сообщения пользователя. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-regenerate",
  title: "Веб · чат-операции · перегенерация ответа",
  description:
    "Реальная отправка сообщения авторизованным пользователем (тратит квоту на dev). " +
    "После получения ответа у последнего user-сообщения появляется кнопка «Перегенерировать» " +
    "(MessageActions, isUser-ветка). Клик по ней инициирует повторный ask-запрос " +
    "(handleRegenerate в MessagesArea), генерация успешно завершается и тост об ошибке " +
    "«Не удалось перегенерировать сообщение» не появляется.",
  kind: "auto",
  suites: ["regression", "daily"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["llm-orchestrator", "conversations-service"],
  checks: [
    {
      text: "После отправки сообщения и получения ответа у последнего user-сообщения видна и активна кнопка «Перегенерировать».",
    },
    {
      text: "Клик по «Перегенерировать» запускает новый ask-запрос (200 OK), генерация завершается (кнопка возвращается в состояние send), тост «Не удалось перегенерировать сообщение» отсутствует, ответ ассистента не пуст.",
    },
  ],
  tags: ["web", "chat", "auth", "regenerate", "chat-ops"],
});

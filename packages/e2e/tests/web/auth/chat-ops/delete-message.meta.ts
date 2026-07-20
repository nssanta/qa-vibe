/** Мета сценария: удаление сообщения из ленты чата. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-delete",
  title: "Веб · чат-операции · удаление сообщения",
  description:
    "Реальная отправка сообщения авторизованным пользователем (тратит квоту на dev), " +
    "затем удаление ответа ассистента через меню «Ещё» → «Удалить» (MoreActionsModal → " +
    "DeleteModal → deleteMessage). После подтверждения DELETE-запрос успешен, " +
    "сообщение пропадает из ленты (data-chat-message-id контейнер удаляется из DOM).",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["conversations-service"],
  checks: [
    {
      text: "Удаление сообщения через «Ещё» → «Удалить» → подтверждение в модалке убирает сообщение из ленты (количество контейнеров уменьшается на 1), тост «Сообщение успешно удалено» появляется.",
    },
  ],
  tags: ["web", "chat", "auth", "delete", "chat-ops"],
});

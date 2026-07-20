/** Мета сценария: стриминг ответа ассистента в чате. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-streaming",
  title: "Веб · чат-ядро · стриминг ответа",
  description:
    "Реальная отправка сообщения (тратит квоту): composer переходит в состояние " +
    "generating сразу после инициации запроса чата, затем возвращается в состояние " +
    "send по завершении стрима, а ответ ассистента дорастает до непустого текста.",
  kind: "auto",
  suites: ["daily"],
  platforms: ["chromium"],
  requires: ["chat"],
  envPolicy: { dev: "full", prod: "skip" },
  relatedServices: ["llm-orchestrator", "conversations-service", "api-gateway"],
  checks: [
    {
      text: "После клика «Отправить» уходит POST .../llm/user/chat/ask и composer переходит в data-state=generating.",
    },
    {
      text: "По завершении стрима composer возвращается в data-state=send, а последнее сообщение содержит непустой текст ответа.",
    },
  ],
  tags: ["web", "chat", "guest", "streaming", "core"],
});

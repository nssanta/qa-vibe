/** Мета сценария: вложение файла в чате переживает reload страницы. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-file-refresh",
  title: "Веб · чат · вложение файла переживает reload страницы",
  description:
    "После F5 (полная перезагрузка вкладки) активный диалог с ранее прикреплённым " +
    "файлом восстанавливается (currentConversation персистится через zustand persist " +
    "в localStorage), и вопрос по содержимому файла всё ещё получает ответ с кодовым " +
    "словом. В карантине: устойчивость связки «reload → восстановление диалога → " +
    "ответ модели по файлу» не перепроверялась многократно на момент написания.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: [
    "llm-orchestrator",
    "rag-agents",
    "file-service",
    "conversations-service",
  ],
  checks: [
    {
      text: "После reload страницы (F5) активный диалог с прикреплённым файлом восстанавливается, и вопрос по содержимому файла получает ответ с кодовым словом из файла.",
    },
  ],
  tags: ["web", "chat", "rag", "attachments", "auth", "quarantine"],
});

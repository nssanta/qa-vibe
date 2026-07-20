/** Мета сценария: просмотр промпта и agent trace на сообщении ассистента. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-prompt-trace",
  title: "Веб · чат-операции · просмотр промпта и agent trace",
  description:
    "Реальная отправка сообщения авторизованным пользователем (тратит квоту на dev). " +
    "Кнопки «Просмотр промпта» (Eye2Icon, открывает PromptPreviewModal) и «Agent Trace» " +
    "(Activity, открывает TraceModal) видны на сообщении ассистента только для " +
    "пользователей из allowlist/VITE_PROMPT_PREVIEW_ALL (canPreviewPrompt) — на dev " +
    "открыты для реального пользователя сессии. Оба модальных окна открываются и " +
    "показывают контент (не застревают в состоянии ошибки).",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["llm-orchestrator", "conversations-service", "rag-agents"],
  checks: [
    {
      text: "Кнопка «Просмотр промпта» открывает модалку «Prompt Trace» с содержимым промпта (без ошибки загрузки).",
    },
    {
      text: "Кнопка «Agent Trace» открывает модалку «Agent Trace» без ошибки загрузки данных трассировки.",
    },
  ],
  tags: ["web", "chat", "auth", "prompt", "trace", "chat-ops"],
});

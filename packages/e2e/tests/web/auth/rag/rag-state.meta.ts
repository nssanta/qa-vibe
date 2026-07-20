/** Мета сценария: серверный RAG-контракт (роутинг решает оркестратор). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.rag-conversation-state",
  title: "Веб · чат · RAG решает сервер; is_rag диалога — только хранение",
  description:
    "ФАКТИЧЕСКИЙ КОНТРАКТ RAG (подтверждён кодом llm-orchestrator, " +
    "internal/chat/service.go:843 applyRAGRoutingPolicy, разведка 2026-07-19): " +
    "клиентское поле `rag` в POST …/chat/ask сервером ПОЛНОСТЬЮ игнорируется и " +
    "перезаписывается серверной политикой. RAG включается оркестратором при: " +
    "(1) deep_analysis=true (кнопка «глубокое исследование»), (2) готовой базе " +
    "знаний у выбранного бота (status=ready), (3) документ-файлах в текущем " +
    "сообщении, (4) note_ids, (5) документ-файлах в истории диалога. Флаг " +
    "is_rag диалога (PATCH /conversations/:id) оркестратор НЕ читает — он " +
    "влияет только на хранение в conversations-service. Поэтому проверки " +
    "чек-листа §10–12 вида «Network → ask rag:true/false» устарели и заменены " +
    "поведенческими (ответ по содержимому файла — web.chat-file-attach). Здесь " +
    "проверяется контракт хранения is_rag; fixme-тест фиксирует, что поле rag " +
    "в ask не передаётся фронтом (мёртвый код ToggleButtons.tsx:21,38, " +
    "ChatPage/index.tsx:1340, MessagesArea.tsx:762) — по решению команды это " +
    "новая норма, не баг.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: [
    "llm-orchestrator",
    "rag-agents",
    "conversations-service",
    "api-gateway",
  ],
  checks: [
    {
      text: "PATCH /conversations/:id { is_rag: true } → GET детали диалога возвращает is_rag=true (контракт хранения).",
    },
    {
      text: "PATCH /conversations/:id { is_rag: false } → GET детали диалога возвращает is_rag=false (контракт хранения).",
    },
    {
      text: "(документирующий fixme) Поле rag в теле ask фронтом не передаётся; серверный роутинг RAG от него не зависит (см. applyRAGRoutingPolicy) — это норма текущей архитектуры.",
    },
  ],
  tags: ["web", "chat", "rag", "auth", "server-contract"],
});

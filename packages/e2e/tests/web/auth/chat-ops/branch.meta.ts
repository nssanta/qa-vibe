/** Мета сценария: создание новой ветки чата из сообщения. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-branch",
  title: "Веб · чат-операции · ветка чата из сообщения",
  description:
    "Фича отключена во фронте: пункт «Ветка в новом чате» в MoreActionsModal " +
    "(src/components/ChatPage/new/MoreActionsModal.tsx) закомментирован (JSX-блок " +
    "`onNewBranch` целиком в комментарии), хотя проп `onNewBranch` продолжает " +
    "прокидываться через MessageActions/MessageBubble. Живой прогон против dev " +
    "(2026-07-17) подтвердил: меню «Ещё» на ответе ассистента показывает только " +
    "«Ответить» / «Редактировать» / «Удалить» — пункта ветки нет. Тест — fixme до " +
    "включения фичи во фронте.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: false,
  relatedServices: ["conversations-service"],
  checks: [
    {
      text: "Пункт создания новой ветки чата из сообщения (со связкой названия чата) присутствует в UI и работает — ЗАБЛОКИРОВАНО: фича закомментирована во фронте.",
    },
  ],
  tags: ["web", "chat", "auth", "branch", "chat-ops", "fixme"],
});

/** Мета сценария: чат с двумя агентами (один вопрос — два ответа). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-two-agents",
  title: "Веб · misc · чат с двумя агентами",
  description:
    "Данные/бэкенд-контракт ПОДДЕРЖИВАЮТ несколько ботов на чат (Conversation.bots: " +
    "Bot[], ask-payload query_for_bots: BotQuery[] — массив), а рендер ленты уже " +
    "умеет разводить несколько pendingBots на одно сообщение (MessagesArea.tsx). " +
    "НО все три поверхности выбора бота во фронте (maracuya_web, ветка dev) " +
    "принудительно ограничивают выбор ОДНИМ ботом на чат: CreateChat.tsx " +
    "toggleBotSelection — явный блок 'если выбран 1 агент и пытаемся добавить " +
    "нового — блокируем' (if (prev.length >= 1) return prev), EditChat.tsx " +
    "handleBotSelectAndSave — setSelectedBotIds([bot.id]) (всегда массив из одного), " +
    "ChatAgentSwitcher.tsx handleSelectBot — updateConversation(..., { bots: [bot] }) " +
    "(всегда заменяет выбор одним ботом и сразу закрывает свитчер). Создать чат с " +
    "двумя агентами через UI сейчас невозможно — тест fixme до появления " +
    "мультивыбора в одной из этих поверхностей.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["llm-orchestrator", "conversations-service"],
  checks: [
    {
      text: "Чат можно создать/отредактировать с двумя выбранными агентами одновременно (EditChat/CreateChat/ChatAgentSwitcher) — ЗАБЛОКИРОВАНО: все три компонента принудительно схлопывают выбор к одному боту.",
    },
    {
      text: "Один вопрос в таком чате даёт по одному ответу от каждого из двух ботов (query_for_bots с двумя элементами) — не проверяется, недостижимо через UI при текущем контракте.",
    },
  ],
  tags: ["web", "chat", "auth", "multi-agent", "misc", "fixme"],
});

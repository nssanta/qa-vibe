/** Мета сценария: тумблеры инструментов композера («поиск», «глубокое исследование»). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-toggles",
  title: "Веб · чат-операции · тумблеры инструментов композера",
  description:
    "Тумблеры «поиск» и «глубокое исследование» в композере (ToggleButtons.tsx, " +
    "aria-pressed + акцентная точка-индикатор) переключаются визуально по клику. " +
    "Один прогон (@quarantine — дороже и дольше обычного) реально отправляет " +
    "сообщение с включённым поиском и дожидается ответа ассистента.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["llm-orchestrator", "web-search-engine"],
  checks: [
    {
      text: "Клик по тумблеру «поиск» переключает его состояние (aria-pressed) и визуальный индикатор; повторный клик возвращает исходное состояние. Аналогично для «глубокое исследование».",
    },
    {
      text: "(@quarantine) Отправка сообщения с включённым тумблером «поиск» доходит до ответа ассистента (ask-запрос 200 OK, генерация завершается).",
    },
  ],
  tags: ["web", "chat", "auth", "toggles", "search", "chat-ops"],
});

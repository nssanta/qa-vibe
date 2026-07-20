/** Мета сценария: смоук — модель-провайдер по умолчанию отвечает на сообщение гостя. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-provider-answers",
  title: "Веб · чат-ядро · смоук ответа модели-провайдера",
  description:
    "Реальная отправка сообщения (тратит квоту): после отправки на модели по умолчанию " +
    "приходит непустой ответ. Переключение провайдера гостем и повтор проверки на другой " +
    "модели НЕ реализовано здесь: выбор любой модели в ChatAgentSwitcher.handleSelectBot " +
    "безусловно блокируется useGuestGuard (открывает модалку входа) раньше любой логики " +
    "выбора — см. web.chat-model-switcher, тест «выбор модели гостем открывает модалку " +
    "входа». Смоук ограничен моделью, выбранной по умолчанию для гостя.",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: ["chat"],
  envPolicy: { dev: "full", prod: "skip" },
  relatedServices: [
    "llm-orchestrator",
    "openrouter-provider",
    "deepseek-provider",
    "local-provider",
    "conversations-service",
    "api-gateway",
  ],
  checks: [
    {
      text: "Отправка сообщения на модели по умолчанию завершается непустым ответом ассистента.",
    },
  ],
  tags: ["web", "chat", "guest", "smoke", "core"],
});

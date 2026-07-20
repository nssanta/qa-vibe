/** Мета сценария: гостевые взаимодействия в чате. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-guest",
  title: "Веб · гостевые взаимодействия в чате",
  description:
    "Проверка интерактива чата для гостя: переключение вкладок сайдбара, диалог " +
    "выбора модели, кнопка нового чата, CTA логина, ввод текста и (опционально) " +
    "отправка сообщения с получением стримингового ответа.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "conversations-service", "llm-orchestrator"],
  checks: [
    {
      text: "Вкладки сайдбара (Агенты/Папки/Чаты) переключаются без ошибок, composer остаётся доступен.",
    },
    {
      text: "Переключатель модели/агента открывает диалог со списком моделей (секция «Модели»), закрывается по Escape.",
    },
    { text: "Кнопка нового чата сохраняет composer видимым и редактируемым." },
    { text: "Гость видит CTA логина; клик ведёт на /auth/login." },
    { text: "Ввод текста активирует кнопку отправки." },
    {
      text: "Гость может отправить сообщение и получить стриминговый ответ (только при E2E_ALLOW_CHAT=1).",
    },
  ],
  tags: ["web", "chat", "guest"],
});

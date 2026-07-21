/** Мета сценария: сайдбар списка чатов (гостевой доступ). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-list-sidebar",
  title: "Веб · сайдбар списка чатов",
  description:
    "Гостевые проверки сайдбара: по умолчанию сайдбар развёрнут и показывает " +
    "«Настройки»/«Новый чат»/вкладки; вкладки Чаты/Агенты/Папки переключаются, " +
    "активная отражается в URL (?tab=). Переименование/пин/удаление/копирование " +
    "чатов требуют логина и реальных чатов — не входят в этот сценарий (авторизованная волна).",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    {
      text: "Сайдбар развёрнут по умолчанию: «Настройки», «Новый чат» и вкладки Чаты/Агенты/Папки видны.",
    },
    {
      text: "Вкладки Чаты/Агенты/Папки переключаются; активная отражается в URL (?tab=agents/folders; «Чаты» — по умолчанию), остальные — нет.",
    },
    {
      text:
        "[fixme] Сворачивание сайдбара в узкую rail-панель кликом — известный дефект maracuya_web: " +
        "onToggle не подключён в SideBarHeader (см. отчёт задачи), кликом свернуть нельзя.",
    },
  ],
  tags: ["web", "chat-list", "sidebar", "guest"],
});

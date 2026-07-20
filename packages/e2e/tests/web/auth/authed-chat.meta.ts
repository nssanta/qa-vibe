/** Мета сценария: чат авторизованного пользователя. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.authed-chat",
  title: "Веб · чат авторизованного пользователя",
  description:
    "Проверки для залогиненной сессии: /users/me возвращает не-гостя, гостевой CTA " +
    "логина скрыт, вкладка настроек открывается.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    { text: "GET /users/me успешен, роль сессии не равна guest." },
    {
      text: "В чате залогиненного пользователя гостевой CTA логина отсутствует.",
    },
    {
      text: "Вкладка настроек (/chat?tab=settings) открывается, тело страницы не пустое.",
    },
  ],
  tags: ["web", "chat", "auth"],
});

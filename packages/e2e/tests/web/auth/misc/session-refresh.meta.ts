/** Мета сценария: авторизованная сессия переживает reload (F5). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.session-refresh",
  title: "Веб · misc · сессия переживает F5",
  description:
    "Залогиненная сессия остаётся авторизованной после перезагрузки страницы: " +
    "/chat открывается без гостевого CTA «Войти» и GET /users/me резолвит роль " +
    "не-гостя; после page.reload() оба признака сохраняются, композер остаётся " +
    "интерактивным (кнопка отправки disabled на пустом поле, enabled при вводе " +
    "текста). Быстрая проверка — реальных ask-запросов не делает, квоту не тратит.",
  kind: "auto",
  suites: ["regression", "daily"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    {
      text: "После открытия /chat: CTA «Войти» отсутствует, GET /users/me → роль не guest.",
    },
    {
      text: "После page.reload(): CTA «Войти» по-прежнему отсутствует, GET /users/me → роль не guest.",
    },
    {
      text: "Композер после reload интерактивен: кнопка отправки disabled на пустом поле и enabled после ввода текста.",
    },
  ],
  tags: ["web", "auth", "session", "reload", "misc"],
});

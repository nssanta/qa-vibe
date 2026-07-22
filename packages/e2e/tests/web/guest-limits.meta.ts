/** Мета сценария: гостевые запреты действий (GUEST_FORBIDDEN) на уровне API. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.guest-limits",
  title: "Веб · гость · запрещённые действия (API)",
  description:
    "Гостевая политика (api-gateway internal/middleware/guest_policy.go) отсекает " +
    "запрещённые гостю действия ДО роутинга в целевой сервис — 403 GUEST_FORBIDDEN " +
    "независимо от тела запроса. Проверка на уровне API (не UI): дешёво, " +
    "детерминированно, ничего не тратит.",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "full" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    { text: "GET /users/me (private) для гостя → role=guest." },
    { text: "POST /files/upload/bulk для гостя → 403 GUEST_FORBIDDEN." },
    { text: "POST /bots/create для гостя → 403 GUEST_FORBIDDEN." },
  ],
  tags: ["web", "guest", "api-gateway"],
});

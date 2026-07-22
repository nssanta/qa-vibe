/** Мета сценария: гостевой бутстрап (POST /users/guest) реально поднимает сессию. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "auth.guest-bootstrap",
  title: "Веб · auth-methods · гостевой бутстрап",
  description:
    "Проверка, что анонимная гостевая сессия РЕАЛЬНО поднимается бэкендом (POST " +
    "/users/guest), а не просто открывается страница чата. Признак №1 (надёжный, " +
    "API) — GET /users/me на свежей, отдельно поднятой гостевой сессии резолвит " +
    "role=guest. Признак №2 (UI) — /chat с этой сессией открывается, композер " +
    "интерактивен и виден гостевой CTA «Войти». Сессия поднимается в отдельном " +
    "«холодном» browser-контексте (не через storageState проекта) — так проверка " +
    "остаётся детерминированной независимо от того, под каким web-проектом " +
    "фактически исполняется файл (подробности — в комментарии спеки).",
  kind: "auto",
  suites: ["auth-methods", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "POST /users/guest поднимает сессию: GET /users/me по этой сессии резолвит role=guest.",
    },
    {
      text: "С этой сессией /chat открывается, композер интерактивен (editable), виден гостевой CTA «Войти».",
    },
  ],
  tags: ["web", "auth", "guest", "methods"],
});

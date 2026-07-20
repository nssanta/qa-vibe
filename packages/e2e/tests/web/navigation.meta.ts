/** Мета сценария: публичные маршруты и навигация веб-приложения. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.navigation",
  title: "Веб · публичные маршруты и навигация",
  description:
    "Проверка маршрутизации: редирект корня на /chat, рендер юридических страниц " +
    "с реальным текстом и страница 404 для неизвестного маршрута.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    { text: "Корень / редиректит на /chat." },
    {
      text: "Страницы /terms, /privacy, /rules рендерят содержательный текст (более 200 символов).",
    },
    {
      text: "Неизвестный маршрут показывает страницу not-found: composer отсутствует, тело страницы не пустое.",
    },
  ],
  tags: ["web", "navigation"],
});

/** Мета сценария: переключение тёмной/светлой темы в настройках. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.settings-theme",
  title: "Веб · настройки: переключение тёмной/светлой темы",
  description:
    "Проверка переключения темы оформления в разделе «Настройки → Персонализация»: " +
    "переключение на тёмную/светлую тему и сохранение выбора после " +
    "перезагрузки страницы. Доступно гостю без логина.",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Переключение на тёмную тему меняет data-theme/класс <html> и записывает выбор в localStorage.",
    },
    {
      text: "Переключение на светлую тему возвращает светлую цветовую схему.",
    },
    { text: "Выбранная тема сохраняется после page.reload()." },
  ],
  tags: ["web", "settings", "theme"],
});

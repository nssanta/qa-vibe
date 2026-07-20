/** Мета сценария: смоук веб-чата для гостя. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.smoke",
  title: "Веб · смоук гостевого чата",
  description:
    "Базовая проверка живости веб-приложения: гость попадает на /chat, ключевые " +
    "контролы чата присутствуют, страница грузится без JS-ошибок.",
  kind: "auto",
  suites: ["smoke", "daily"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    {
      text: "Гость попадает на /chat: заголовок содержит maracuya, путь = /chat, чат готов к работе.",
    },
    {
      text: "Ключевые контролы чата видимы и активны: кнопка нового чата, настройки, вкладки сайдбара (Чаты/Агенты/Папки), кнопка отправки, переключатель модели.",
    },
    {
      text: "При загрузке страницы не возникает необработанных ошибок (pageerror).",
    },
  ],
  tags: ["web", "smoke"],
});

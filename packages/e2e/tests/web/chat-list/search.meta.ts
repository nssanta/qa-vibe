/** Мета сценария: поиск по чатам в сайдбаре (гостевой доступ). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-list-search",
  title: "Веб · поиск по чатам в сайдбаре",
  description:
    "Гостевые проверки инлайн-поиска в шапке сайдбара: раскрытие поля по клику на " +
    "переключатель, ввод текста не ломает интерфейс, повторный клик закрывает и " +
    "очищает поле. Реального совпадения по чатам не проверяем — у гостя чатов нет.",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    {
      text: "Клик по переключателю поиска раскрывает поле «Поиск» и переводит на него фокус.",
    },
    {
      text: "Ввод текста в поле поиска не ломает интерфейс: composer остаётся видимым и доступным.",
    },
    {
      text: "Повторный клик по переключателю закрывает и очищает поле поиска; «Новый чат» снова кликабелен.",
    },
  ],
  tags: ["web", "chat-list", "search", "guest"],
});

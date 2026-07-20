/** Мета сценария: страница поддержки (Настройки → «Поддержка и контакты»). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.support-page",
  title: "Веб · страница поддержки",
  description:
    "Проверка секции «Поддержка и контакты» в настройках: открывается гостю через " +
    "клик из настроек и напрямую по URL, показывает реквизиты юрлица, три вида " +
    "поддержки (Telegram/Whatsapp/Email) кликабельны и ведут по ожидаемым адресам.",
  kind: "auto",
  suites: ["daily", "smoke"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Секция поддержки открывается кликом «Настройки» → «Поддержка и контакты», а также напрямую по URL /settings?section=support.",
    },
    {
      text: "Отображаются реквизиты юрлица (наименование, ИНН, email) и кнопка «Копировать»; все три кнопки поддержки (Telegram/Whatsapp/Email) видны и кликабельны.",
    },
    {
      text: "Кнопки Telegram и Whatsapp открывают внешнюю ссылку (t.me/wa.me) в новой вкладке.",
    },
    {
      text: "Кнопка Email не уводит с текущей страницы (mailto-переход не является навигацией в этой же вкладке).",
    },
  ],
  tags: ["web", "support"],
});

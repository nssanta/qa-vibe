/** Мета сценария: смоук Telegram mini-app. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "telegram.smoke",
  title: "Telegram · смоук mini-app",
  description:
    "Базовая проверка mini-app: загрузка в Telegram-контексте без редиректа на бота, " +
    "инициация авторизационного обмена с живым шлюзом, недостижимость чата при " +
    "невалидных launch-данных.",
  kind: "auto",
  suites: ["smoke", "daily"],
  platforms: ["mobile-chrome"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "telegram-manager"],
  checks: [
    {
      text: "Приложение грузится в Telegram-контексте и не редиректит на t.me/<bot>: остаёмся на telegram.maracuya.ru/telegram, React смонтирован.",
    },
    {
      text: "Инициируется mini-app авторизация против живого шлюза (POST /users/miniapp/auth), который отклоняет несигнованные launch-данные (400/401/403).",
    },
    {
      text: "При невалидных launch-данных защищённый /chat не достигается, composer отсутствует.",
    },
  ],
  tags: ["telegram", "smoke"],
});

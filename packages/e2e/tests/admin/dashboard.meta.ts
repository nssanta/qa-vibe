/** Мета сценария: доступ к дашборду админ-панели. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "admin.dashboard",
  title: "Админка · доступ к дашборду",
  description:
    "Проверка контроля доступа и загрузки дашборда: неавторизованный доступ " +
    "редиректит на /login, авторизованный дашборд грузится, список пользователей " +
    "доступен и содержит поиск.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["admin-auth"],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Неавторизованный доступ к /dashboard/users редиректит на /login с заголовком «Войти».",
    },
    {
      text: "Авторизованный дашборд грузится, виден пункт навигации «Пользователи».",
    },
    {
      text: "Список пользователей /dashboard/users доступен и содержит поле поиска.",
    },
  ],
  tags: ["admin", "dashboard"],
});

/** Мета сценария: API-проверка разделов админки за пределами «Пользователи». */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "admin.sections-api",
  title: "Админка · API · разделы аналитики/агентов/администраторов",
  description:
    "Проверка API разделов аналитики, агентов и администраторов. " +
    "E2E_ADMIN_TOKEN обменивается через POST /admin/refresh на access-токен, " +
    "после чего выполняются GET-запросы с Authorization: Bearer " +
    "(см. src/fixtures/admin.ts). Для /admin/admins требуется тестовая " +
    "учётная запись с правами super-admin. Проверка не подтверждает " +
    "визуальное поведение, подписи или навигацию отдельного frontend " +
    "приложения админки; эти экраны требуют самостоятельной UI-приёмки.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["admin-auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "POST /admin/refresh с E2E_ADMIN_TOKEN отдаёт рабочий access_token (тот же путь, что admin-приложение проходит само при загрузке).",
    },
    {
      text: "GET /admin/analytics/users/summary с Bearer access_token → 200 (раздел «Аналитика» бэкенда доступен).",
    },
    {
      text: "GET /admin/agents/list с Bearer access_token → 200 (раздел «Агенты» бэкенда доступен).",
    },
    {
      text: "GET /admin/admins с Bearer access_token → 200 и массив администраторов. Требуется токен выделенного тестового аккаунта с правами super-admin.",
    },
  ],
  tags: ["admin", "api", "analytics", "agents", "admins"],
});

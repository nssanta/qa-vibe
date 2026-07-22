/** Мета сценария: API-проверка разделов админки за пределами «Пользователи». */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "admin.sections-api",
  title: "Админка · API · разделы аналитики/агентов/администраторов",
  description:
    "Гэп покрытия (Фаза 4, п.3 «Админка разделы 2-4»). До этого сценария " +
    "автотесты покрывали только раздел «Пользователи» (dashboard.spec.ts). " +
    "ОГРАНИЧЕНИЕ: фронтенд админ-панели — отдельный, не наш репозиторий (CORS " +
    "в api-gateway ссылается на admin-panel.maracuya.{dev,ru}, исходников нет " +
    "в полирепо may_2026) — верифицировать реальные селекторы/тексты нав-пунктов " +
    "невозможно, поэтому UI-проверки этих разделов не пишем вслепую (см. " +
    "docs/SCENARIOS_FOR_QA.md принцип «честно manual, не фейковый зелёный тест»). " +
    "Вместо этого — прямые API-проверки по КОНТРАКТУ бэкенда (сверено по " +
    "api-gateway/internal/admin/api/router.go): обмен E2E_ADMIN_TOKEN " +
    "(refresh) на access-токен через тот же публичный POST /admin/refresh, " +
    "которым пользуется само admin-приложение при загрузке (см. " +
    "src/fixtures/admin.ts), затем GET-запросы к разделам аналитики, агентов и " +
    "реестра администраторов с Authorization: Bearer. Соответствие «раздел N» " +
    "→ конкретный пункт навигации панели НЕ проверялось (нет доступа к UI) — " +
    "см. manual-пункты чек-листа с пометкой «уточнить у Данила» для визуальной " +
    "части этих разделов.",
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
      text: "GET /admin/admins с Bearer access_token → 200 и массив администраторов (раздел «Администраторы», super-admin-only — предполагается, что сид-админ, из которого выпущен E2E_ADMIN_TOKEN, всегда super-admin, см. AdminService.SeedAdmin).",
    },
  ],
  tags: ["admin", "api", "analytics", "agents", "admins"],
});

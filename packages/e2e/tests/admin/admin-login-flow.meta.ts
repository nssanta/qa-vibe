/** Мета сценария: полный вход в админ-панель через форму реальными кредами. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "auth.admin-login",
  title: "Auth · админка · полный вход через форму",
  description:
    "В отличие от admin.login (только рендер формы и негативные пути), этот " +
    "сценарий проходит через форму /login целиком реальными учётными данными " +
    "QA-admin-аккаунта: заполняет email/пароль, кликает «Войти» и убеждается, " +
    "что приложение доводит до дашборда (не остаётся на /login). Креды берутся " +
    "из E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD (без дефолтов) — без них тест " +
    "самоскипается. Идёт в отдельном чистом browser-контексте, не переиспользуя " +
    "adminRefreshToken-инъекцию фикстуры (E2E_ADMIN_TOKEN) — проверяется именно " +
    "форма, а не byte-путь через токен.",
  kind: "auto",
  suites: ["auth-methods"],
  platforms: ["chromium"],
  requires: ["admin-credentials"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Форма /login заполняется реальными email+password и отправляется кликом «Войти».",
    },
    {
      text: "После успешного входа приложение уводит с /login в /dashboard (не остаётся на форме).",
    },
    {
      text: "В дашборде виден пункт навигации «Пользователи» — признак полноценной (не гостевой) сессии.",
    },
  ],
  tags: ["admin", "auth", "auth-methods", "login"],
});

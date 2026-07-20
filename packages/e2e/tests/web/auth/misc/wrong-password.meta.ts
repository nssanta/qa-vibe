/** Мета сценария: логин с неверным паролем возвращает внятную ошибку. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.login-wrong-password",
  title: "Веб · misc · логин с неверным паролем",
  description:
    "POST /users/login (публичный, gateway/public/api/v1 → users.LoginRequest) " +
    "с существующим email и заведомо неверным паролем возвращает корректный " +
    "4xx-ответ с внятным телом ошибки (ErrorResponse{error}), а не 500. " +
    "Запрос выполняется в ОТДЕЛЬНОМ browser-контексте без storageState " +
    "(browser.newContext), чтобы не задеть текущую авторизованную сессию — " +
    "неверный пароль на бэкенде не должен разлогинивать/портить существующую сессию.",
  kind: "auto",
  suites: ["regression", "daily"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "POST /users/login с неверным паролем в отдельном browser-контексте (без storageState) возвращает 4xx (не 500) с непустым сообщением об ошибке в теле.",
    },
    {
      text: "Текущая авторизованная сессия (основной page/storageState) не затронута — запрос идёт в изолированном контексте.",
    },
  ],
  tags: ["web", "auth", "login", "negative", "misc"],
});

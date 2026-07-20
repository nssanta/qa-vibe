/** Мета сценария: страница входа веб-приложения. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.login-page",
  title: "Веб · страница входа",
  description:
    "Проверка поверхности авторизации: полнота формы входа, поведение при пустой " +
    "отправке и переход к шагу ввода кода при валидном email.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Форма входа отрисована полностью: заголовок, поле идентификатора, кнопка «Продолжить», кнопки соцпровайдеров, ссылки на условия и политику.",
    },
    {
      text: "Пустая отправка не переводит на шаг ввода кода: остаёмся на шаге идентификатора, OTP-шаг не появляется.",
    },
    {
      text: "Валидный email продвигает на шаг ввода 6-значного кода (POST /users/login/code успешен).",
    },
  ],
  tags: ["web", "auth"],
});

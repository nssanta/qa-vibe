/** Мета сценария: полный вход по коду на почту через UI (email OTP). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "auth.email-otp",
  title: "Auth · email OTP · полный вход по коду на почту",
  description:
    "Полный UI-флоу passwordless-логина по коду из письма: /auth/login → ввод " +
    "auth.userEmail → сабмит (POST /users/login/code через форму, реально " +
    "шлёт письмо) → OTP-шаг → код получен через retrieveVerificationCode " +
    "(env/mongo/hitl — см. src/auth/codeRetriever.ts) → код введён в поля " +
    "кода → переход на /chat → гость перестаёт быть гостем (гостевой CTA " +
    "«Войти» больше не отображается). Самоскип, если retrieveVerificationCode " +
    "вернул null (codeStrategy=none или источник недоступен) — код на верификацию " +
    "вслепую не отправляется. На проде без HITL/E2E_VERIFICATION_CODE сценарий " +
    "самоскипается ПОСЛЕ отправки письма (сам сабмит формы уже произошёл, как и " +
    "в web.login-page).",
  kind: "semi",
  suites: ["auth-methods"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Ввод auth.userEmail и сабмит формы идентификатора переводит на OTP-шаг (появляется кнопка «Назад» и поля ввода кода).",
    },
    {
      text: "Код, полученный через retrieveVerificationCode, вводится в поля кода (1 поле целиком или по цифре на 6 полей — по факту рендера) и уводит с /auth/login на /chat.",
    },
    {
      text: "После успешного входа гость перестаёт быть гостем: гостевой CTA «Войти» на /chat больше не отображается.",
    },
  ],
  hitl: {
    kind: "otp-email",
    prompt:
      "Введите 6-значный код из письма, отправленного на тестовый email (E2E_USER_EMAIL) для входа.",
  },
  tags: ["web", "auth", "auth-methods", "otp", "email", "login"],
});

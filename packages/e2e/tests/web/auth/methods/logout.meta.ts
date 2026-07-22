/** Мета сценария: логаут сбрасывает собственную сессию до гостевой. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "auth.logout",
  title: "Веб · auth-methods · логаут",
  description:
    "Самодостаточный сценарий в ИЗОЛИРОВАННОМ контексте: поднимает СВОЮ " +
    "одноразовую сессию (вход по коду на почту) → убеждается, что вошёл (нет " +
    "гостевого CTA) → POST /users/logout + сброс cookie + reload /chat → снова " +
    "виден гостевой CTA «Войти». Логаут гасит ИМЕННО эту, собственную сессию, а " +
    "не общий storageState.user — поэтому НЕ роняет параллельные web-auth тесты " +
    "(в отличие от наивной реализации через ambient-сессию). Требует источника " +
    "кода (dev(mongo)/HITL); без него — самоскип (потому kind: semi).",
  kind: "semi",
  suites: ["auth-methods"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: false,
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Поднята собственная сессия входом по коду (вошёл: гостевой CTA отсутствует).",
    },
    {
      text: "POST /users/logout своей сессии + сброс cookie + reload /chat → снова виден гостевой CTA «Войти».",
    },
  ],
  tags: ["web", "auth", "logout", "methods"],
});

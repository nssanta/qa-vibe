/** Мета сценария: флоу пополнения баланса открывается до платёжной формы (без ввода карты). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.payment-popup",
  title: "Веб · биллинг · попап пополнения баланса (до ввода карты)",
  description:
    "Кнопка «Пополнить» в «Настройки → Аккаунт и подписки» (`Subscription.tsx`, " +
    "`handleTopUp`) открывает диалог выбора суммы (`TopUpModal`) с пакетами пополнения — " +
    "это проверяется реальным (не fixme) тестом. " +
    "НАХОДКА (живой прогон на dev, 2026-07-19) — вторая проверка (доход до реальной " +
    "платёжной формы Т-Банк) сейчас НЕДОСТУПНА В UI, двойная причина: " +
    "(1) инфраструктура — `POST /payments/user/topup` (`topupBalance()`) на dev отвечает " +
    '`400 {"error":"tinkoff init: tinkoff credentials are not configured"}` — Tinkoff ' +
    "credentials не настроены на этом стенде; " +
    '(2) фронт-баг — `TinkoffPaymentModal.tsx` переводит `mode` в `"error"` (строки 453, ' +
    "482, 497) при сбое инициации, но ни одна JSX-ветка это не проверяет (только " +
    "showConsent/isLoading/showWidget/showIframe) — модалка молча остаётся пустым " +
    "оверлеем без единого сообщения пользователю, тупик независимо от причины сбоя. " +
    "Вторая проверка оформлена как `test.fixme` с цитатами кода — переоткрыть после " +
    "настройки Tinkoff credentials на dev и/или починки рендера ошибки. " +
    "Намеренно НЕ проверяется попап «Недостаточно средств» (`BalanceModal.tsx`, initialStep " +
    "'info', тот же флоу выбора суммы дальше) — его безопасный триггер (гостевой лимит) " +
    "не оправдывает трату реального баланса тестового PRO-аккаунта; это ручной пункт.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: false,
  relatedServices: ["calculation-service", "api-gateway"],
  checks: [
    {
      text: "Клик «Пополнить» открывает диалог выбора суммы (TopUpModal): заголовок/описание видны, есть хотя бы один пакет пополнения.",
    },
    {
      text: "(fixme — недоступно в UI на dev, см. находку в описании) Выбор пакета доходит до реальной платёжной формы Т-Банк (виджет SpeedPay или хостед-iframe) — тест останавливается здесь, ввод данных карты не выполняется.",
    },
  ],
  tags: ["web", "billing", "auth", "payment", "settings"],
});

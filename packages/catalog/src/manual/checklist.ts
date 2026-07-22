/**
 * Ручной чек-лист — ярус B матрицы платформ.
 *
 * Пункты, которые нельзя (или пока нельзя) автоматизировать Playwright'ом:
 * реальные устройства, нативные Telegram Mini App, десктоп-приложения,
 * OAuth-провайдеры и живые платежи картой. Все элементы — `kind: 'manual'`
 * и входят в наборы `manual` и `daily`.
 */

import { defineScenario } from "../defineScenario.js";
import type { ScenarioMeta } from "../schema.js";

/** Общие наборы для всех ручных пунктов яруса B. */
const manualSuites = ["manual", "daily"];

/**
 * Первые пункты ручного чек-листа (ярус B).
 * Порядок фиксирован для стабильного отображения в панели/боте.
 */
export const manualChecklist: ScenarioMeta[] = [
  defineScenario({
    id: "manual.ios-safari-real.chat-smoke",
    title: "iPhone Safari (реальное устройство): смоук чата",
    description:
      "Ручная проверка базового сценария чата на реальном iPhone в Safari.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["ios-safari-real"],
    requires: ["auth", "chat"],
    checks: [
      { text: "Страница чата открывается и не ломает вёрстку на iOS Safari" },
      {
        text: "Сообщение пользователю отправляется, приходит ответ ассистента",
      },
      { text: "Стриминг ответа отображается плавно, без обрывов" },
    ],
    tags: ["tier-b", "mobile", "real-device"],
  }),
  defineScenario({
    id: "manual.telegram-mini-app.ios",
    title: "Telegram Mini App (реальный iOS): запуск и базовый чат",
    description:
      "Ручная проверка Mini App внутри нативного клиента Telegram на iOS.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["telegram-mini-app-ios"],
    requires: ["auth", "chat"],
    checks: [
      { text: "Mini App запускается из бота и авторизует пользователя" },
      { text: "Интерфейс корректно вписан в webview Telegram (тема, отступы)" },
      { text: "Отправка сообщения и получение ответа работают" },
    ],
    tags: ["tier-b", "telegram", "real-device"],
  }),
  defineScenario({
    id: "manual.telegram-mini-app.android",
    title: "Telegram Mini App (реальный Android): запуск и базовый чат",
    description:
      "Ручная проверка Mini App внутри нативного клиента Telegram на Android.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["telegram-mini-app-android"],
    requires: ["auth", "chat"],
    checks: [
      { text: "Mini App запускается из бота и авторизует пользователя" },
      { text: "Интерфейс корректно вписан в webview Telegram (тема, отступы)" },
      { text: "Отправка сообщения и получение ответа работают" },
    ],
    tags: ["tier-b", "telegram", "real-device"],
  }),
  defineScenario({
    id: "manual.desktop-app.win-mac",
    title: "Desktop App (Windows/macOS): запуск и смоук",
    description:
      "Ручная проверка десктоп-приложения на Windows и macOS: запуск и базовый чат.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["desktop-windows", "desktop-macos"],
    requires: ["auth", "chat"],
    checks: [
      { text: "Приложение устанавливается и запускается на Windows и macOS" },
      { text: "Вход в аккаунт проходит успешно" },
      { text: "Базовый чат работает (отправка/ответ/стриминг)" },
    ],
    tags: ["tier-b", "desktop", "real-device"],
  }),
  defineScenario({
    id: "manual.auth.google-oauth",
    title: "Вход через Google OAuth",
    description:
      "Ручная проверка авторизации через Google (реальный аккаунт, согласие, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Кнопка «Войти через Google» ведёт на страницу согласия Google" },
      {
        text: "После согласия происходит редирект обратно и пользователь авторизован",
      },
      { text: "Профиль (имя/email) подтягивается из Google-аккаунта" },
    ],
    tags: ["tier-b", "auth", "oauth"],
  }),
  defineScenario({
    id: "manual.auth.yandex-oauth",
    title: "Вход через Yandex OAuth",
    description:
      "Ручная проверка авторизации через Yandex (реальный аккаунт, согласие, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Кнопка «Войти через Yandex» ведёт на страницу согласия Yandex" },
      {
        text: "После согласия происходит редирект обратно и пользователь авторизован",
      },
      { text: "Профиль (имя/email) подтягивается из Yandex-аккаунта" },
    ],
    tags: ["tier-b", "auth", "oauth"],
  }),
  defineScenario({
    id: "manual.auth.vk-oauth",
    title: "Вход через VK OAuth",
    description:
      "Ручная проверка авторизации через VK (реальный аккаунт, согласие, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Открыть /auth/login и кликнуть «Войти через VK»" },
      { text: "Происходит редирект на страницу согласия VK" },
      {
        text: "После согласия — редирект обратно на callback, пользователь авторизован",
      },
      {
        text: "Профиль (имя/аватар) подтягивается из VK-аккаунта, доступен /chat",
      },
    ],
    tags: ["tier-b", "auth", "oauth"],
  }),
  defineScenario({
    id: "manual.auth.ok-oauth",
    title: "Вход через OK (Одноклассники) OAuth",
    description:
      "Ручная проверка авторизации через Одноклассники (реальный аккаунт, согласие, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Открыть /auth/login и кликнуть «Войти через Одноклассники»" },
      { text: "Происходит редирект на страницу согласия OK" },
      {
        text: "После согласия — редирект обратно на callback, пользователь авторизован",
      },
      {
        text: "Профиль (имя/аватар) подтягивается из OK-аккаунта, доступен /chat",
      },
    ],
    tags: ["tier-b", "auth", "oauth"],
  }),
  defineScenario({
    id: "manual.auth.mail-oauth",
    title: "Вход через Mail.ru OAuth",
    description:
      "Ручная проверка авторизации через Mail.ru (реальный аккаунт, согласие, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Открыть /auth/login и кликнуть «Войти через Mail.ru»" },
      { text: "Происходит редирект на страницу согласия Mail.ru" },
      {
        text: "После согласия — редирект обратно на callback, пользователь авторизован",
      },
      {
        text: "Профиль (имя/email) подтягивается из Mail-аккаунта, доступен /chat",
      },
    ],
    tags: ["tier-b", "auth", "oauth"],
  }),
  defineScenario({
    id: "manual.auth.telegram-widget",
    title: "Вход через Telegram Login Widget",
    description:
      "Ручная проверка авторизации через Telegram Login Widget (реальный аккаунт, подтверждение в клиенте Telegram, редирект).",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      { text: "Открыть /auth/login и кликнуть «Войти через Telegram»" },
      {
        text: "Открывается виджет Telegram Login, подтверждение происходит в реальном клиенте Telegram",
      },
      {
        text: "После подтверждения — редирект обратно на callback, пользователь авторизован",
      },
      {
        text: "Профиль (имя/username) подтягивается из Telegram-аккаунта, доступен /chat",
      },
    ],
    tags: ["tier-b", "auth", "oauth", "telegram"],
  }),
  defineScenario({
    id: "manual.auth.telegram-miniapp-login",
    title: "Позитивный вход через Telegram Mini App (подписанный initData)",
    description:
      "Ручная проверка позитивной авторизации внутри Telegram Mini App: initData подписан реальным ботом, автоматом недостижимо.",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["telegram-mini-app-ios", "telegram-mini-app-android"],
    requires: ["auth"],
    checks: [
      { text: "Mini App запущен из реального бота Telegram (не эмуляция)" },
      {
        text: "initData, переданный клиентом Telegram, подписан настоящим ботом и проходит проверку подписи на бэкенде",
      },
      { text: "Пользователь авторизуется без дополнительных шагов" },
      { text: "После входа доступен /chat внутри webview Mini App" },
    ],
    tags: ["tier-b", "auth", "telegram", "real-device"],
  }),
  defineScenario({
    id: "manual.auth.phone-captcha",
    title: "Вход по телефону со слайдер-капчей",
    description:
      "Ручная проверка входа по номеру телефона с прохождением слайдер-капчи (getCaptcha) — решается только человеком.",
    kind: "manual",
    suites: [...manualSuites, "auth-methods"],
    platforms: ["web"],
    requires: ["auth"],
    checks: [
      {
        text: "Открыть /auth/login, выбрать вход по номеру телефона, ввести реальный номер и отправить запрос кода",
      },
      {
        text: "Появляется слайдер-капча (getCaptcha); пройти её вручную (перетащить слайдер)",
      },
      { text: "После успешной капчи приходит SMS/звонок с кодом" },
      { text: "Ввод корректного кода авторизует пользователя, доступен /chat" },
    ],
    tags: ["tier-b", "auth", "captcha"],
  }),
  defineScenario({
    id: "manual.payment.card-topup",
    title: "Реальный платёж картой: пополнение баланса",
    description:
      "Ручная проверка живого платежа картой: пополнение баланса, попап успеха, начисление кредитов.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["auth", "credit-topup"],
    destructive: true,
    relatedServices: ["api-gateway", "calculation-service"],
    checks: [
      {
        text: "Оплата картой проходит без ошибок на стороне платёжного провайдера",
      },
      { text: "Попап успешной оплаты показывается пользователю" },
      { text: "Кредиты/баланс начисляются на счёт в корректном размере" },
    ],
    tags: ["tier-b", "payment", "real-money"],
  }),
];

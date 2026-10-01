/**
 * Ручной чек-лист — ярус B матрицы платформ.
 *
 * Пункты, которые нельзя (или пока нельзя) автоматизировать Playwright'ом:
 * реальные устройства, нативные Telegram Mini App, десктоп-приложения,
 * OAuth-провайдеры и живые платежи картой. Все элементы — `kind: 'manual'`
 * и входят в наборы `manual` и `daily` (см. `__tests__/checklist.test.ts` —
 * это проверяемый инвариант, как и 2–4 проверки на пункт).
 *
 * Дополнительные ручные проверки покрывают истечение срока хранения,
 * интерфейс администрирования, регистрацию на реальных устройствах и
 * поведение длинных диалогов. Их ограничения описаны в каждом сценарии.
 * Для всех пунктов сохраняются `manualSuites` и 2–4 проверки.
 */

import { defineScenario } from "../defineScenario.js";
import type { ScenarioMeta } from "../schema.js";

/** Общие наборы для всех ручных пунктов чек-листа (инвариант, см. тесты). */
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

  // ───────────────────────────────────────────────────────────────────────
  // Дополнительные проверки, требующие ручной приёмки или подготовки данных.
  // ───────────────────────────────────────────────────────────────────────

  defineScenario({
    id: "manual.export.expired-image-500",
    title:
      "Экспорт сообщения с картинкой, чей срок хранения истёк (ожидаем 500)",
    description:
      "Негативная проверка экспорта сообщения с недоступным сгенерированным " +
      "изображением. Требуется заранее подготовить вложение с истёкшим сроком " +
      "хранения и подтвердить его удаление. Браузерный набор не управляет " +
      "сроками хранения или базой файлового сервиса, поэтому этот сценарий " +
      "остаётся ручным. Подготовку данных и изменение сроков хранения " +
      "согласуйте с оператором изолированного тестового стенда.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["auth", "chat"],
    relatedServices: [
      "image_video_service",
      "file-service",
      "conversations-service",
    ],
    checks: [
      {
        text: "Сгенерировать картинку в чате (image_mode/imagine-бот) под реальным аккаунтом — получить сообщение с вложением-картинкой.",
      },
      {
        text: "На изолированном тестовом стенде дождаться истечения срока хранения или согласовать подготовку просроченного вложения с оператором. Подтвердить, что файл недоступен (GET по file_id → 404 либо вложение пропало из сообщения). Не менять сроки хранения или базу файлового сервиса без отдельного разрешения.",
      },
      {
        text: "На сообщении с (уже недоступной) картинкой нажать «Скачать» → по очереди PDF/Word/LaTeX (см. web.chat-download) и зафиксировать реальный код ответа/поведение.",
      },
      {
        text: "Ожидание: либо изящный экспорт без картинки, либо понятный тост об ошибке. Если фактически — необработанный HTTP 500 (или сырая серверная ошибка без внятного тоста) — это баг, репортить бэку с точным ответом (код, тело, какой формат экспорта).",
      },
    ],
    tags: ["manual", "export", "file-service", "negative", "edge-case"],
  }),

  defineScenario({
    id: "manual.admin.analytics-marketing-ui",
    title: "Админка · раздел «Аналитика/Маркетинг» — ручная UI-проверка",
    description:
      "Ручная проверка интерфейса аналитики и маркетинга. " +
      "Автотест admin.sections-api проверяет доступность API, включая " +
      "GET /admin/analytics/users/summary, но не расположение элементов " +
      "и поведение экранов. Перед проверкой подтвердите у ответственного " +
      "за продукт состав раздела, графики, таблицы, фильтры и доступные " +
      "действия. Изменение бюджетов, UTM-записей и signup-grant выполняйте " +
      "только с разрешением на выделенном тестовом стенде.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["admin-auth"],
    relatedServices: ["api-gateway"],
    checks: [
      {
        text: "Пункт навигации раздела аналитики/маркетинга открывается и не ломает вёрстку.",
      },
      {
        text: "Сводка/таймсерии/топ-траты/топ-модели/топ-провайдеры по пользователям отображаются данными, а не пусто/ошибкой.",
      },
      {
        text: "Трафик/UTM-реестр/рекламные бюджеты: списки видны, создание/удаление (CRUD) реально работает.",
      },
      {
        text: "Тумблер signup-grant (маркетинговая фича) переключается и сохраняется.",
      },
    ],
    tags: ["tier-b", "admin", "analytics", "requires-ui-review"],
  }),

  defineScenario({
    id: "manual.admin.agents-management-ui",
    title: "Админка · раздел «Агенты/боты» — ручная UI-проверка",
    description:
      "Ручная проверка управления публичным каталогом ботов в админке: " +
      "создание, редактирование, удаление и доступные инструменты. Этот " +
      "раздел отличается от пользовательских приватных агентов, которые " +
      "проверяет web.auth.agents.*. UI и селекторы админки этим набором " +
      "не подтверждены; уточните у ответственного за продукт расположение " +
      "раздела, поля формы и наличие предпросмотра. Используйте выделенные " +
      "тестовые записи и согласуйте изменяющие данные действия.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["admin-auth"],
    relatedServices: ["api-gateway", "bots-service"],
    checks: [
      {
        text: "Раздел «Агенты/боты» открывается, список публичных ботов каталога виден.",
      },
      {
        text: "Создание нового бота из админки сохраняется и появляется в общем каталоге /bots/list.",
      },
      {
        text: "Редактирование существующего бота (модель/промпт/tier) сохраняется и реально меняет поведение бота в чате.",
      },
      { text: "Удаление бота из админки убирает его из каталога." },
    ],
    tags: ["tier-b", "admin", "agents", "requires-ui-review"],
  }),

  defineScenario({
    id: "manual.admin.super-admin-ui",
    title:
      "Админка · разделы «Администраторы/Промокоды/Тарифы» (super-admin) — ручная UI-проверка",
    description:
      "Ручная проверка экранов с правами super-admin: аккаунты " +
      "администраторов, промокоды, промо-кампании, цены и тестовое пополнение. " +
      "Доступность API не подтверждает работу этих экранов; перед проверкой " +
      "согласуйте их актуальный состав с ответственным за продукт. " +
      "ДЕСТРУКТИВНЫЕ действия меняют права, цены и данные. Выполняйте их " +
      "только с явным разрешением на изолированном тестовом стенде, " +
      "с выделенными аккаунтами и согласованным восстановлением данных.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["admin-auth"],
    destructive: true,
    relatedServices: ["api-gateway"],
    checks: [
      {
        text: "Раздел администраторов: список видим, создание нового админа с ограниченными правами реально ограничивает его доступ (per-permission gating).",
      },
      {
        text: "Промокоды: создание/редактирование/удаление промокода отражается в реальном флоу применения промокода пользователем.",
      },
      {
        text: "Промо-кампании: создание, toggle вкл/выкл, просмотр статистики (stats) работают без ошибок.",
      },
      {
        text: "Курс обмена/наценка/цены подписок/тестовый топап: изменение значения суперадмином сохраняется и подхватывается остальной платформой (напр. новая цена подписки видна пользователю).",
      },
    ],
    tags: [
      "tier-b",
      "admin",
      "super-admin",
      "promocodes",
      "requires-ui-review",
    ],
  }),

  defineScenario({
    id: "manual.registration.desktop-app",
    title: "Регистрация нового аккаунта — Desktop App (Windows/macOS)",
    description:
      "Ручная проверка создания нового аккаунта в Desktop App. " +
      "manual.desktop-app.win-mac проверяет запуск и чат с существующей " +
      "сессией; этот пункт отдельно проверяет регистрацию. Исходники " +
      "нативного клиента и его UI-флоу не входят в этот набор. Перед " +
      "проверкой подтвердите у ответственного за продукт поддерживаемую " +
      "сборку и способ регистрации: веб-обёртка или отдельный нативный экран.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["desktop-windows", "desktop-macos"],
    requires: ["auth"],
    checks: [
      {
        text: "Приложение предлагает создать НОВЫЙ аккаунт (не только войти в существующий) на первом запуске.",
      },
      {
        text: "Регистрация нового email/номера проходит до конца (код подтверждения, согласие с условиями) и приводит в рабочий чат.",
      },
      {
        text: "Свежесозданный аккаунт — на дефолтном (free) тарифе, без остатков от предыдущих сессий на этом устройстве.",
      },
    ],
    tags: [
      "tier-b",
      "desktop",
      "registration",
      "real-device",
      "requires-ui-review",
    ],
  }),

  defineScenario({
    id: "manual.registration.telegram-miniapp",
    title: "Регистрация нового аккаунта — Telegram Mini App (iOS/Android)",
    description:
      "Ручная проверка первого входа нового пользователя в Telegram Mini " +
      "App: создание аккаунта, начальный тариф, предусмотренный бонус и " +
      "онбординг. manual.telegram-mini-app.* проверяет запуск и чат, а " +
      "manual.auth.telegram-miniapp-login — вход с существующей сессией. " +
      "Здесь требуется реальный Telegram-клиент с подписанным initData " +
      "и отдельный разрешённый тестовый аккаунт; браузерная эмуляция " +
      "не заменяет эту проверку.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["telegram-mini-app-ios", "telegram-mini-app-android"],
    requires: ["auth"],
    checks: [
      {
        text: "Совершенно новый Telegram-аккаунт (без предыдущей истории с ботом) запускает Mini App и авторизуется без доп. шагов (initData).",
      },
      {
        text: "Свежесозданный аккаунт — на дефолтном (free) тарифе; если предусмотрен signup-grant бонус — он начислен.",
      },
      {
        text: "Приветственный/онбординг-экран (если есть) корректно отображается только при первом входе, не при повторных.",
      },
    ],
    tags: ["tier-b", "telegram", "registration", "real-device"],
  }),

  defineScenario({
    id: "manual.registration.mobile-web-safari",
    title:
      "Регистрация нового аккаунта — мобильный веб (реальный iPhone Safari)",
    description:
      "Ручная проверка регистрации в мобильном веб-интерфейсе на реальном " +
      "iPhone Safari. Этот пункт не покрывает отдельное нативное мобильное " +
      "приложение. Основной email-OTP флоу проверяется auth.web-registration " +
      "на десктопе; здесь нужно отдельно проверить клавиатуру, " +
      "автозаполнение кода из iOS и форму на небольшом экране. Подтвердите " +
      "поддержку выбранной версии iOS у ответственного за продукт.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["ios-safari-real"],
    requires: ["auth"],
    checks: [
      {
        text: "Форма /auth/login на реальном iPhone Safari не ломает вёрстку (поля читаемы, клавиатура не перекрывает кнопку отправки).",
      },
      {
        text: "iOS-автозаполнение кода подтверждения (AutoFill из Сообщений/Почты) реально работает или хотя бы не мешает ручному вводу.",
      },
      {
        text: "Регистрация нового email доходит до /chat, свежий аккаунт на дефолтном (free) тарифе.",
      },
    ],
    tags: [
      "tier-b",
      "mobile",
      "registration",
      "real-device",
      "requires-ui-review",
    ],
  }),

  defineScenario({
    id: "manual.chat-history.token-limit-compression",
    title:
      "История чата ≤20k токенов: сжатие L0→L1→L2→L3 (conversations-service)",
    description:
      "Ручная проверка поведения длинного диалога и сохранения смысла " +
      "ранних сообщений после сжатия истории. Браузерные наблюдения " +
      "не доказывают переходы между внутренними уровнями памяти L0–L3. " +
      "Для проверки этих переходов нужен отдельный backend integration-тест " +
      "conversations-service. Длинный диалог расходует квоту: заранее " +
      "согласуйте тестовый аккаунт, объём сообщений и лимит расходов.",
    kind: "manual",
    suites: manualSuites,
    platforms: ["web"],
    requires: ["auth", "chat", "llm"],
    destructive: false,
    relatedServices: ["conversations-service", "llm-orchestrator"],
    checks: [
      {
        text: "Долгий диалог (десятки пар сообщений, суммарно ощутимо больше 20 000 токенов истории) не роняет чат и не режет контекст резко/заметно для пользователя.",
      },
      {
        text: "Вопрос про факт из САМОГО начала длинного диалога (после того, как ранние пары должны были уйти в L1/L2/L3) получает содержательный ответ — хотя бы общую суть факта, пусть не дословно (сжатие теряет детали по конструкции PROMPT_L1/L2/L3, это ожидаемо).",
      },
      {
        text: "Уточнить у ответственного за продукт, есть ли пользовательский индикатор сжатия истории, и проверить его при наличии. Если индикатора нет, подтвердить внутренние переходы отдельным backend integration-тестом; успешный ответ в чате сам по себе этого не доказывает.",
      },
    ],
    tags: ["manual", "chat", "memory", "backend-task", "edge-case"],
  }),
];

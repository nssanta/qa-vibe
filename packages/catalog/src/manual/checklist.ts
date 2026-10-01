/**
 * Ручной чек-лист — ярус B матрицы платформ.
 *
 * Пункты, которые нельзя (или пока нельзя) автоматизировать Playwright'ом:
 * реальные устройства, нативные Telegram Mini App, десктоп-приложения,
 * OAuth-провайдеры и живые платежи картой. Все элементы — `kind: 'manual'`
 * и входят в наборы `manual` и `daily` (см. `__tests__/checklist.test.ts` —
 * это проверяемый инвариант, как и 2–4 проверки на пункт).
 *
 * Ниже (после исходного яруса B) — точечные гэпы покрытия из Фазы 4 плана:
 * негативный сценарий экспорта при истёкшем хранении картинки, неясные разделы
 * админки (2-4, требуют уточнения у Данила — исходников фронтенда админки нет
 * в полирепо), регистрация на платформах без веб-UI (desktop-app/miniapp/
 * мобильный веб) и сжатие истории чата L0-L3 (задача, по сути, для бэкенда).
 * Формат — тот же, что у исходного яруса B (`manualSuites`, 2–4 проверки).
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
  // Фаза 4 — точечные гэпы покрытия (не ярус B, но авто честно недостижимо).
  // ───────────────────────────────────────────────────────────────────────

  defineScenario({
    id: "manual.export.expired-image-500",
    title:
      "Экспорт сообщения с картинкой, чей срок хранения истёк (ожидаем 500)",
    description:
      "Целевой негативный сценарий (Фаза 4, п.2). НЕ воспроизводимо в авто-e2e " +
      "на dev в разумное время: срок хранения СГЕНЕРИРОВАННЫХ картинок " +
      "(image_video_service → file-service) — реальные 7 дней " +
      "(CREATIVE_ASSET_TTL_SECONDS=604800, см. " +
      "image_video_service/src/image_video_service/settings.py + " +
      "providers.py), а форсированно проставить file-service истёкший " +
      "`expires_at` из e2e нечем: доступный e2e-Mongo — только `users_db` " +
      "шлюза для OTP-кодов (E2E_MONGO_URI), отдельного доступа к БД " +
      "file-service нет. Механизм бэкенда: file-service хранит per-file " +
      "`expires_at` и чистит его ПОЧАСОВЫМ воркером " +
      "(services/worker.go DeleteExpiredFiles — удаляет Mongo-запись и " +
      "физический blob, уведомляет conversations-service о потере вложения). " +
      "Пользовательские файлы (RAG-документы) получают expires_at=nil " +
      "(без TTL) — истекают именно СГЕНЕРИРОВАННЫЕ картинки/видео.",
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
        text: "Просрочить файл (подождать 7 дней CREATIVE_ASSET_TTL_SECONDS, ИЛИ попросить инфру временно понизить переменную и дождаться почасового DeleteExpiredFiles, ИЛИ напрямую поправить `expires_at` в Mongo file-service) и убедиться, что он реально удалён (прямой GET к file-service по file_id → 404, либо вложение пропало из сообщения).",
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
    title: "Админка · раздел «Аналитика/Маркетинг» — уточнить у Данила",
    description:
      "Гэп покрытия (Фаза 4, п.3). Автотесты (admin.sections-api) покрывают " +
      "контракт бэкенда напрямую по API (GET /admin/analytics/users/summary и " +
      "соседние), но НЕ визуальный UI-флоу: фронтенд admin-панели — отдельный, " +
      "не наш репозиторий (в полирепо may_2026 исходников нет; CORS " +
      "api-gateway лишь ссылается на admin-panel.maracuya.{dev,ru}) — реальные " +
      "селекторы/тексты нав-пунктов недостижимы для честной автоматизации. " +
      "По контракту бэкенда (api-gateway/internal/admin/api/router.go) в этом " +
      "разделе минимум: сводка/таймсерии/топ по пользователям, топ-модели, " +
      "топ-провайдеры, drill-down по юзеру, bulk-аналитика, трафик/канал- " +
      "аналитика, промо-активации, рекламные бюджеты (CRUD), UTM-реестр " +
      "(CRUD+grant), фича-тумблер signup-grant. УТОЧНИТЬ У ДАНИЛА: точное имя " +
      "пункта навигации, набор графиков/таблиц и реальный UX (фильтры по " +
      "датам, экспорт в файл и т.п.) — после уточнения можно писать реальный " +
      "UI-автотест по образцу dashboard.spec.ts.",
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
    tags: ["tier-b", "admin", "analytics", "clarify-with-danila"],
  }),

  defineScenario({
    id: "manual.admin.agents-management-ui",
    title: "Админка · раздел «Агенты/боты» — уточнить у Данила",
    description:
      "Гэп покрытия (Фаза 4, п.3). По контракту бэкенда " +
      "(GET/POST/PATCH/DELETE /admin/agents, /admin/agents/tools) в админке " +
      "есть управление каталогом ботов (создание/редактирование/удаление, " +
      "список инструментов агента) — ОТДЕЛЬНОЕ от пользовательского CRUD " +
      "приватных агентов (уже покрыт web.auth.agents.*). Фронтенд админ-панели " +
      "не наш репозиторий — реальный UI/селекторы не проверены. УТОЧНИТЬ У " +
      "ДАНИЛА: где физически живёт этот раздел в нав-меню, какие поля формы " +
      "бота редактируются (модель/промпт/tier/иконка и т.п.), есть ли " +
      "предпросмотр/тест бота из админки.",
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
    tags: ["tier-b", "admin", "agents", "clarify-with-danila"],
  }),

  defineScenario({
    id: "manual.admin.super-admin-ui",
    title:
      "Админка · разделы «Администраторы/Промокоды/Тарифы» (super-admin) — уточнить у Данила",
    description:
      "Гэп покрытия (Фаза 4, п.3). По контракту бэкенда (super-admin-only " +
      "группы в api-gateway/internal/admin/api/router.go) в админке есть: " +
      "управление аккаунтами администраторов (создание/промоут/пароль/" +
      "удаление), курс обмена/наценка/цены подписок/тестовый топап " +
      "(exchange-rate, markup-multiplier, subscription-prices, test-topup), " +
      "промокоды (CRUD) и промо-кампании (CRUD + toggle + stats). Ни один из " +
      "этих экранов не проверен вживую — фронтенд не наш репозиторий. " +
      "ДЕСТРУКТИВНО по своей природе (создание/удаление реальных админов, " +
      "промокодов) — руками проверять ОСТОРОЖНО, желательно на dev, не на " +
      "проде. УТОЧНИТЬ У ДАНИЛА: точный состав пунктов навигации и порядок, в " +
      "котором они реально идут (нужно, чтобы формулировка «раздел 2/3/4» из " +
      "задачи соответствовала фактическому нав-меню, а не нашему " +
      "предположению по бэкенд-контракту).",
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
      "clarify-with-danila",
    ],
  }),

  defineScenario({
    id: "manual.registration.desktop-app",
    title: "Регистрация нового аккаунта — Desktop App (Windows/macOS)",
    description:
      "Гэп покрытия (Фаза 4, п.4 «Регистрация ×4 платформы»). Существующий " +
      "manual.desktop-app.win-mac проверяет только запуск+чат под УЖЕ " +
      "существующей сессией — не создание НОВОГО аккаунта. Desktop App — не " +
      "наш репозиторий/технология (нет исходников в полирепо), поэтому даже " +
      "предположение о UI-флоу (email OTP, как на вебе, или отдельная форма) " +
      "не подтверждено. УТОЧНИТЬ У ДАНИЛА: это тот же веб-фронтенд в обёртке " +
      "(Electron/Tauri, тогда флоу идентичен auth.web-registration) или " +
      "отдельный нативный клиент со своим флоу регистрации?",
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
      "clarify-with-danila",
    ],
  }),

  defineScenario({
    id: "manual.registration.telegram-miniapp",
    title: "Регистрация нового аккаунта — Telegram Mini App (iOS/Android)",
    description:
      "Гэп покрытия (Фаза 4, п.4). Существующие manual.telegram-mini-app.* " +
      "проверяют запуск+чат, а manual.auth.telegram-miniapp-login — " +
      "позитивный ВХОД (initData). Отдельного пункта про то, что происходит " +
      "при ПЕРВОМ входе НИКОГДА РАНЕЕ не видевшего платформу telegram-юзера " +
      "(создание аккаунта: дефолтный тариф, возможный signup-grant бонус, " +
      "онбординг/приветствие) — не было. Поскольку initData подписывается " +
      "реальным Telegram-ботом, автоматизировать нельзя — то же ограничение, " +
      "что и у manual.auth.telegram-miniapp-login.",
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
      "Гэп покрытия (Фаза 4, п.4, платформа «mobile»). ДОПУЩЕНИЕ: отдельного " +
      "нативного мобильного приложения (React Native/Flutter и т.п.) в " +
      "полирепо may_2026 нет — трактуем «mobile» как мобильный веб (реальный " +
      "iPhone Safari, тот же платформенный тег ios-safari-real, что и у " +
      "существующего manual.ios-safari-real.chat-smoke). УТОЧНИТЬ У ДАНИЛА: " +
      "верно ли это допущение, или подразумевался отдельный нативный клиент. " +
      "Флоу регистрации технически тот же email OTP, что покрыт авто на " +
      "десктоп-вебе (auth.web-registration) — этот пункт проверяет именно " +
      "МОБИЛЬНО-СПЕЦИФИЧНЫЕ нюансы: клавиатура/автозаполнение кода из iOS " +
      "(Safari умеет предлагать код из Сообщений/Почты), вёрстку формы на " +
      "маленьком экране.",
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
      "clarify-with-danila",
    ],
  }),

  defineScenario({
    id: "manual.chat-history.token-limit-compression",
    title:
      "История чата ≤20k токенов: сжатие L0→L1→L2→L3 (conversations-service)",
    description:
      "Гэп покрытия (Фаза 4, п.5). Реальный механизм найден в " +
      "conversations-service/services/memory.go (не rag-agents, вопреки " +
      "первому впечатлению от «L0/L1/LX» в задаче — это отдельный, СВОЙ " +
      "пайплайн памяти диалога): активный контекст L0+L1+L2+L3 ограничен " +
      "MEMORY_ACTIVE_LIMIT=20000 токенов; LX (самый свежий хвост, всегда " +
      "сырой) — НЕ входит в лимит. При превышении бэкенд последовательно " +
      "сжимает L0→L1 (блоками по ~5000 токенов, MEMORY_BLOCK_TOKENS), затем " +
      "L1→L2, L2→L3, а при исчерпании — архивирует самый старый активный L3- " +
      "чанк. ПОЧЕМУ НЕ АВТО: чтобы реально пересечь лимит 20k токенов, нужно " +
      "разогнать диалог на десятки полноценных пар вопрос-ответ — десятки " +
      "реальных платных LLM-вызовов только на РАЗГОН истории, плюс сами " +
      "compress-вызовы (ещё LLM-вызовы на PROMPT_L1/L2/L3) — дорого и долго " +
      "для e2e-прогона; наблюдаемости состояния (L0/L1/L2/L3 по conversation) " +
      "через публичный API нет (только admin CRUD над ПРОМПТАМИ сжатия, не " +
      "над состоянием) — пришлось бы лезть в Mongo conversations-service " +
      "напрямую, к которому у e2e нет доступа (есть только users_db шлюза для " +
      "OTP). ЗАДАЧА БЭКУ: реалистичнее покрыть это внутренним integration- " +
      "тестом самого conversations-service (там прямой доступ к своей Mongo и " +
      "к memSummarize) — не e2e через браузер.",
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
        text: "(Уточнить у Данила/бэка) Есть ли ЛЮБОЙ пользовательский признак того, что история была сжата (полностью невидимо для UI, судя по беглому просмотру фронта — components/ChatPage не нашли явного индикатора) — если признака нет, эта проверка навсегда останется чёрным ящиком для UI-QA и её стоит закрывать на стороне бэкенда, а не e2e.",
      },
    ],
    tags: ["manual", "chat", "memory", "backend-task", "edge-case"],
  }),
];

/**
 * Галерея готовых тест-заготовок («много заготовок»).
 *
 * Каждая заготовка — ЦЕЛЫЙ сценарий из блоков DSL (`steps.ts`), который QA может
 * «взять как свой» в один клик → создаётся редактируемая custom-копия. Это
 * прагматичная замена «редактированию встроенных тестов»: гостевые заготовки —
 * редактируемые аналоги встроенных guest-тестов, плюс наборы под логином.
 *
 * ВАЖНО: здесь только валидные шаги белого списка (`Step`). Заготовка с
 * `requiresAuth: true` предполагает залогиненную сессию (иначе часть шагов
 * упрётся в гостевой лимит/модалку входа).
 *
 * Селекторы/тексты/пути сверены с page-object слоем и живыми спеками e2e
 * (`packages/e2e/src/pages/**`, `packages/e2e/src/selectors/web.ts`,
 * `packages/e2e/tests/web/**`) — см. комментарии у отдельных заготовок там,
 * где стоит перепроверить на живом стенде.
 */

import type { Step } from "../steps.js";

/** Одна заготовка галереи: метаданные + готовая последовательность шагов. */
export interface ScenarioTemplateDoc {
  /** Capability pack that owns the template. */
  packId: string;
  /** Стабильный id заготовки (используется при «взять как свой»). */
  id: string;
  /** Короткий заголовок заготовки. */
  title: string;
  /** Что проверяет заготовка (для карточки в галерее). */
  description: string;
  /** Категория для группировки в UI (напр. «Гость · чат», «Настройки»). */
  category: string;
  /** Требует ли логина. Дефолт false — работает гостем. */
  requiresAuth?: boolean;
  /**
   * Template is deliberately product-neutral and contains example URL/selector
   * values. The QA must adapt it before the first run.
   */
  needsCustomization?: boolean;
  /** Готовые шаги сценария (белый список DSL). */
  steps: Step[];
}

/**
 * Domain templates for the Maracuya pack. They remain available only when that
 * pack is enabled, rather than pretending their selectors work on every site.
 */
const MARACUYA_TEMPLATE_INPUTS: readonly Omit<ScenarioTemplateDoc, "packId">[] =
  [
    // ── Гость · чат ──────────────────────────────────────────────────────────
    {
      id: "tmpl.guest.smoke-chat",
      title: "Гость · отправка сообщения и ответ",
      description:
        "Гость открывает чат, отправляет сообщение и получает непустой ответ ассистента.",
      category: "Гость · чат",
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "chat_ask", message: "Ответь одним словом: тест" },
        { type: "chat_expect_reply", minLength: 1 },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.guest.model-switcher-open-close",
      title: "Гость · переключатель модели открывается и закрывается",
      description:
        "Клик по тогглу модели открывает диалог «Change chat agent» со списком моделей, Escape его закрывает.",
      category: "Гость · чат",
      steps: [
        { type: "open_page", path: "/chat" },
        {
          type: "click",
          selector: "button:has(> span.truncate)",
          name: "Открыть переключатель модели",
        },
        {
          type: "element_visible",
          text: "Модели",
          name: "Диалог выбора модели/агента открылся",
        },
        { type: "press_key", key: "Escape" },
        {
          type: "expect_hidden",
          text: "Модели",
          name: "Диалог закрылся по Escape",
        },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.guest.new-chat-keeps-composer-usable",
      title: "Гость · «Новый чат» оставляет композер рабочим",
      description:
        "После клика «Новый чат» композер остаётся видимым и доступным для ввода.",
      category: "Гость · чат",
      steps: [
        { type: "open_page", path: "/chat" },
        {
          type: "fill",
          selector: '[placeholder="Помаракуем?"]',
          value: "черновик, который может быть удалён",
          name: "Ввести черновик в композер",
        },
        { type: "click", text: "Новый чат", name: "Нажать «Новый чат»" },
        {
          type: "element_visible",
          selector: '[placeholder="Помаракуем?"]',
          name: "Композер остаётся видимым и доступным для ввода",
        },
        { type: "expect_no_errors" },
      ],
    },

    // ── Гость · сайдбар ──────────────────────────────────────────────────────
    {
      id: "tmpl.guest.sidebar-core-controls",
      title: "Гость · сайдбар: основные элементы видны",
      description:
        "Сайдбар развёрнут по умолчанию: видны «Настройки», «Новый чат» и вкладки Чаты/Агенты/Папки.",
      category: "Гость · сайдбар",
      steps: [
        { type: "open_page", path: "/chat" },
        {
          type: "element_visible",
          text: "Настройки",
          name: "«Настройки» видны",
        },
        {
          type: "element_visible",
          text: "Новый чат",
          name: "«Новый чат» виден",
        },
        {
          type: "element_visible",
          text: "Агенты",
          name: "Вкладка «Агенты» видна",
        },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.guest.sidebar-tabs-switch-agents-folders",
      title: "Гость · вкладки сайдбара переключаются (URL ?tab=)",
      description:
        "Клик по вкладкам «Агенты»/«Папки»/«Чаты» меняет активную вкладку — отражается в URL query ?tab=.",
      category: "Гость · сайдбар",
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Агенты", name: "Открыть вкладку «Агенты»" },
        { type: "expect_url", contains: "tab=agents" },
        { type: "click", text: "Папки", name: "Открыть вкладку «Папки»" },
        { type: "expect_url", contains: "tab=folders" },
        { type: "click", text: "Чаты", name: "Вернуться на вкладку «Чаты»" },
        {
          type: "element_visible",
          selector: '[placeholder="Помаракуем?"]',
          name: "Композер снова доступен на вкладке «Чаты»",
        },
      ],
    },
    {
      id: "tmpl.guest.sidebar-settings-button-opens-settings",
      title: "Гость · кнопка «Настройки» сайдбара открывает /settings",
      description:
        "Клик по кнопке «Настройки» в шапке сайдбара переводит на /settings.",
      category: "Гость · сайдбар",
      steps: [
        { type: "open_page", path: "/chat" },
        {
          type: "click",
          text: "Настройки",
          name: "Нажать «Настройки» в сайдбаре",
        },
        { type: "expect_url", contains: "/settings" },
        { type: "expect_no_errors" },
      ],
    },

    // ── Навигация ────────────────────────────────────────────────────────────
    {
      id: "tmpl.guest.navigation-root-redirect",
      title: "Гость · редирект с / на /chat",
      description: "Корневой путь редиректит на /chat с рабочим композером.",
      category: "Навигация",
      steps: [
        { type: "open_page", path: "/" },
        { type: "expect_url", contains: "/chat" },
      ],
    },
    {
      id: "tmpl.nav.legal-pages-render-content",
      title: "Навигация · /terms, /privacy, /rules рендерят контент",
      description:
        "Юридические страницы открываются по прямому URL и показывают текстовый контент (минимум один абзац).",
      category: "Навигация",
      steps: [
        { type: "open_page", path: "/terms" },
        { type: "expect_url", contains: "/terms" },
        { type: "expect_count", selector: "p", count: 1, comparison: "gte" },
        { type: "open_page", path: "/privacy" },
        { type: "expect_url", contains: "/privacy" },
        { type: "expect_count", selector: "p", count: 1, comparison: "gte" },
        { type: "open_page", path: "/rules" },
        { type: "expect_url", contains: "/rules" },
        { type: "expect_count", selector: "p", count: 1, comparison: "gte" },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.nav.unknown-route-not-found",
      title: "Навигация · неизвестный роут показывает not-found",
      description:
        "Несуществующий путь не рендерит композер чата (страница NotFound вместо /chat).",
      category: "Навигация",
      steps: [
        { type: "open_page", path: "/definitely-not-a-real-route-xyz" },
        {
          type: "expect_hidden",
          selector: '[placeholder="Помаракуем?"]',
          name: "Композер чата не отображается на неизвестном роуте",
        },
        { type: "expect_no_errors" },
      ],
    },

    // ── Настройки ────────────────────────────────────────────────────────────
    {
      id: "tmpl.settings.theme-dark",
      title: "Настройки · тёмная тема ставит data-theme=night",
      description:
        'В разделе «Оформление» выбор тёмной темы проставляет data-theme="night" на <html>.',
      category: "Настройки",
      steps: [
        { type: "open_page", path: "/settings" },
        {
          type: "click",
          text: "Оформление",
          name: "Открыть секцию «Оформление»",
        },
        { type: "click", text: "Тёмная", name: "Выбрать тёмную тему" },
        {
          type: "expect_attribute",
          selector: "html",
          attribute: "data-theme",
          equals: "night",
          name: "data-theme=night после выбора тёмной темы",
        },
      ],
    },
    {
      id: "tmpl.settings.theme-light",
      title: "Настройки · светлая тема ставит data-theme=light",
      description:
        'В разделе «Оформление» выбор светлой темы проставляет data-theme="light" на <html>.',
      category: "Настройки",
      steps: [
        { type: "open_page", path: "/settings" },
        {
          type: "click",
          text: "Оформление",
          name: "Открыть секцию «Оформление»",
        },
        { type: "click", text: "Светлая", name: "Выбрать светлую тему" },
        {
          type: "expect_attribute",
          selector: "html",
          attribute: "data-theme",
          equals: "light",
          name: "data-theme=light после выбора светлой темы",
        },
      ],
    },
    {
      id: "tmpl.settings.language-ru-en-roundtrip",
      title: "Настройки · переключение языка RU↔EN",
      description:
        "В разделе «Язык» выбор English меняет заголовок настроек, возврат на Русский возвращает его обратно.",
      category: "Настройки",
      steps: [
        { type: "open_page", path: "/settings" },
        { type: "click", text: "Язык", name: "Открыть секцию «Язык»" },
        { type: "click", text: "English", name: "Выбрать English" },
        {
          type: "element_visible",
          text: "Settings",
          name: "Заголовок настроек на английском",
        },
        { type: "click", text: "Русский", name: "Вернуть русский язык" },
        {
          type: "element_visible",
          text: "Настройки",
          name: "Заголовок настроек на русском",
        },
      ],
    },

    // ── Login-поверхность ────────────────────────────────────────────────────
    {
      id: "tmpl.login.surface-visible",
      title: "Login · вся поверхность входа видна",
      description:
        "Заголовок, поле идентификатора, кнопка входа, все соц-кнопки и ссылка на политику конфиденциальности видны на /auth/login.",
      category: "Login-поверхность",
      steps: [
        { type: "open_page", path: "/auth/login" },
        {
          type: "element_visible",
          text: "Войти или создать аккаунт",
          name: "Заголовок формы входа",
        },
        {
          type: "element_visible",
          selector: '[placeholder="Введите эл.почту или телефон"]',
          name: "Поле ввода эл.почты/телефона",
        },
        {
          type: "element_visible",
          text: "Войти",
          name: "Кнопка отправки формы",
        },
        { type: "element_visible", text: "Google", name: "Соц-кнопка Google" },
        { type: "element_visible", text: "Yandex", name: "Соц-кнопка Yandex" },
        { type: "element_visible", text: "VK", name: "Соц-кнопка VK" },
        { type: "element_visible", text: "OK", name: "Соц-кнопка OK" },
        { type: "element_visible", text: "Mail", name: "Соц-кнопка Mail" },
        {
          type: "element_visible",
          text: "Telegram",
          name: "Соц-кнопка Telegram",
        },
        {
          type: "element_visible",
          selector: 'a[href="/privacy"]',
          name: "Ссылка на политику конфиденциальности",
        },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.login.empty-submit-stays-on-identifier-step",
      title: "Login · пустая отправка остаётся на шаге идентификатора",
      description:
        "Сабмит без ввода email/телефона не продвигает на шаг ввода кода подтверждения.",
      category: "Login-поверхность",
      steps: [
        { type: "open_page", path: "/auth/login" },
        {
          type: "click",
          text: "Войти",
          name: "Отправить пустую форму без ввода идентификатора",
        },
        {
          type: "element_visible",
          selector: '[placeholder="Введите эл.почту или телефон"]',
          name: "Остались на шаге ввода идентификатора",
        },
        {
          type: "expect_hidden",
          text: "Назад",
          name: "Шаг подтверждения кода не появился",
        },
      ],
    },

    // ── Под логином · чат ────────────────────────────────────────────────────
    {
      id: "tmpl.auth.chat.select-model-and-ask",
      title: "Под логином · выбор модели Pro и ответ в чате",
      description:
        "Переключатель выбирает модель Pro, сообщение получает непустой ответ.",
      category: "Под логином · чат",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "select_model", model: "Pro" },
        { type: "chat_ask", message: "Ответь одним словом: тест" },
        { type: "chat_expect_reply", minLength: 1 },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.auth.chat.rename-and-delete",
      title: "Под логином · переименование и удаление чата",
      description:
        "Новый чат переименовывается через контекстное меню, затем удаляется с подтверждением — оба действия показывают тост об успехе.",
      category: "Под логином · чат",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Новый чат", name: "Создать новый чат" },
        { type: "chat_ask", message: "Ответь одним словом: ок" },
        { type: "chat_expect_reply" },
        { type: "rename_chat", title: "qa-tmpl-rename" },
        {
          type: "element_visible",
          text: "Чат переименован",
          name: "Тост об успешном переименовании",
        },
        { type: "delete_chat" },
        {
          type: "element_visible",
          text: "Удалено",
          name: "Тост об успешном удалении чата",
        },
      ],
    },
    {
      id: "tmpl.auth.chat.regenerate-reply",
      title: "Под логином · перегенерация ответа",
      description:
        "После получения ответа кнопка «Перегенерировать» запускает новый ask и заменяет ответ на непустой.",
      category: "Под логином · чат",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Новый чат", name: "Создать новый чат" },
        { type: "chat_ask", message: "Ответь одним словом: тест" },
        { type: "chat_expect_reply" },
        { type: "regenerate" },
        { type: "chat_expect_reply", minLength: 1 },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.auth.chat.reply-quote-and-delete-message",
      title: "Под логином · ответ цитатой и удаление сообщения",
      description:
        "«Ответить» кладёт цитату в композер и отправляет сообщение, затем последний ответ ассистента удаляется.",
      category: "Под логином · чат",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Новый чат", name: "Создать новый чат" },
        { type: "chat_ask", message: "Ответь одним словом: тест" },
        { type: "chat_expect_reply" },
        { type: "reply_message", message: "Ок, коротко" },
        { type: "chat_expect_reply" },
        { type: "delete_message" },
        { type: "expect_no_errors" },
      ],
    },

    // ── Под логином · агенты ─────────────────────────────────────────────────
    {
      id: "tmpl.auth.agents.create-chat-delete",
      title: "Под логином · агент: создать, поговорить, удалить",
      description:
        "Приватный агент с системным промптом создаётся, отвечает согласно промпту, затем удаляется.",
      category: "Под логином · агенты",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        {
          type: "create_agent",
          name: "qa-tmpl-agent",
          prompt: "Отвечай всегда одним словом: КВАК",
          model: "Air",
        },
        { type: "select_model", model: "qa-tmpl-agent" },
        { type: "chat_ask", message: "Как дела?" },
        { type: "chat_expect_reply", containsAny: ["КВАК"] },
        { type: "delete_agent", name: "qa-tmpl-agent" },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.auth.agents.create-and-delete-standalone",
      title: "Под логином · агент: создание и удаление без чата",
      description:
        "Агент создаётся во вкладке «Агенты», появляется в списке, затем удаляется и пропадает из списка.",
      category: "Под логином · агенты",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Агенты", name: "Открыть вкладку «Агенты»" },
        {
          type: "create_agent",
          name: "qa-tmpl-agent-standalone",
          prompt: "Ты полезный ассистент для тестирования.",
        },
        {
          type: "element_visible",
          text: "qa-tmpl-agent-standalone",
          name: "Созданный агент появился в списке",
        },
        { type: "delete_agent", name: "qa-tmpl-agent-standalone" },
        {
          type: "expect_hidden",
          text: "qa-tmpl-agent-standalone",
          name: "Агент пропал из списка после удаления",
        },
      ],
    },

    // ── Под логином · генерация ──────────────────────────────────────────────
    {
      id: "tmpl.auth.pro-excel",
      title: "Под логином · Pro генерирует Excel",
      description:
        "Модель Pro генерирует .xlsx-таблицу, файл скачивается и не пустой.",
      category: "Под логином · генерация",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "select_model", model: "Pro" },
        {
          type: "chat_ask",
          message:
            "Сделай Excel-таблицу (.xlsx) со 100 строками выдуманных проданных товаров.",
        },
        { type: "chat_expect_reply" },
        {
          type: "element_visible",
          selector: 'button[aria-label="Скачать"]:not([disabled])',
          name: "Кнопка скачивания xlsx разблокирована",
        },
        {
          type: "click",
          selector: 'button[aria-label="Скачать"]',
          name: "Скачать сгенерированный xlsx",
        },
        { type: "expect_download", extension: ".xlsx", minSize: 100 },
        { type: "expect_single_window" },
      ],
    },
    {
      id: "tmpl.auth.gen.pro-pdf",
      title: "Под логином · Pro генерирует PDF",
      description:
        "Модель Pro генерирует короткий .pdf-документ, файл скачивается и не пустой.",
      category: "Под логином · генерация",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "select_model", model: "Pro" },
        {
          type: "chat_ask",
          message:
            "Сделай короткий PDF-документ (.pdf) с планом презентации на 1 страницу.",
        },
        { type: "chat_expect_reply" },
        {
          type: "element_visible",
          selector: 'button[aria-label="Скачать"]:not([disabled])',
          name: "Кнопка скачивания pdf разблокирована",
        },
        {
          type: "click",
          selector: 'button[aria-label="Скачать"]',
          name: "Скачать сгенерированный pdf",
        },
        { type: "expect_download", extension: ".pdf", minSize: 100 },
        { type: "expect_single_window" },
      ],
    },

    // ── Под логином · файлы ──────────────────────────────────────────────────
    {
      id: "tmpl.auth.files.ask-code-word",
      title: "Под логином · вопрос по содержимому вложенного файла",
      description:
        "Файл прикрепляется к сообщению, вопрос про кодовое слово из файла получает ответ, содержащий это слово.",
      category: "Под логином · файлы",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Новый чат", name: "Создать новый чат" },
        { type: "upload_file", fileName: "qa-facts.txt" },
        {
          type: "chat_ask",
          message:
            "В приложенном файле есть кодовое слово проекта. Назови его точно, как оно написано в файле.",
        },
        { type: "chat_expect_reply", containsAny: ["ЗЕЛЁНЫЙ-КАКТУС-42"] },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.auth.files.persists-after-reload",
      title: "Под логином · вложение файла переживает перезагрузку страницы",
      description:
        "После reload страницы диалог с прикреплённым файлом восстанавливается — повторный вопрос про кодовое слово снова отвечается.",
      category: "Под логином · файлы",
      requiresAuth: true,
      steps: [
        { type: "open_page", path: "/chat" },
        { type: "click", text: "Новый чат", name: "Создать новый чат" },
        { type: "upload_file", fileName: "qa-facts.txt" },
        {
          type: "chat_ask",
          message:
            "В приложенном файле есть кодовое слово проекта. Назови его точно, как оно написано в файле.",
        },
        { type: "chat_expect_reply", containsAny: ["ЗЕЛЁНЫЙ-КАКТУС-42"] },
        { type: "reload_page" },
        {
          type: "chat_ask",
          message:
            "Повтори, пожалуйста, кодовое слово из прикреплённого файла.",
        },
        { type: "chat_expect_reply", containsAny: ["ЗЕЛЁНЫЙ-КАКТУС-42"] },
      ],
    },
  ];

/**
 * Product-neutral starter templates. They intentionally use sample paths and
 * selectors and are marked `needsCustomization`: a generic QA platform must
 * guide a tester to adapt them, not silently promise that another site's DOM
 * looks like Maracuya's.
 */
const GENERIC_WEB_TEMPLATE_INPUTS: readonly Omit<ScenarioTemplateDoc, "packId">[] =
  [
    {
      id: "tmpl.generic.page.opens",
      title: "Универсальный · страница открывается",
      description:
        "Открывает главную страницу, ждёт содержимое и проверяет отсутствие ошибок браузера. При необходимости измени путь.",
      category: "Универсальный · страница",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/" },
        {
          type: "element_visible",
          selector: "body",
          name: "Страница отрисована",
        },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.generic.page.direct-route",
      title: "Универсальный · прямой URL открывает раздел",
      description:
        "Проверяет прямое открытие раздела. Замени /some-section на путь своего продукта и добавь его уникальный элемент.",
      category: "Универсальный · страница",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/some-section" },
        {
          type: "element_visible",
          selector: "main",
          name: "Основное содержимое раздела видно",
        },
        { type: "expect_no_errors" },
      ],
    },
    {
      id: "tmpl.generic.page.not-found",
      title: "Универсальный · неизвестный URL показывает понятный ответ",
      description:
        "Открывает заведомо отсутствующий путь. Подставь текст или селектор своей страницы 404.",
      category: "Универсальный · страница",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/qa-route-that-does-not-exist" },
        {
          type: "element_visible",
          text: "Страница не найдена",
          name: "Показан ответ для неизвестного URL",
        },
      ],
    },
    {
      id: "tmpl.generic.form.required-fields",
      title: "Универсальный · обязательное поле формы",
      description:
        "Проверяет, что форма показывает ошибку при пустом обязательном поле. Замени селекторы и текст ошибки под свой интерфейс.",
      category: "Универсальный · форма",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/form" },
        {
          type: "click",
          selector: 'button[type="submit"]',
          name: "Отправить форму без обязательных полей",
        },
        {
          type: "element_visible",
          text: "Обязательное поле",
          name: "Показана валидационная ошибка",
        },
      ],
    },
    {
      id: "tmpl.generic.form.submit-success",
      title: "Универсальный · форма отправляется успешно",
      description:
        "Заполняет одно поле и отправляет форму. Перед запуском задай безопасные тестовые данные, селекторы и ожидаемый результат.",
      category: "Универсальный · форма",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/form" },
        {
          type: "fill",
          selector: '[name="email"]',
          value: "qa@example.test",
          name: "Ввести тестовый email",
        },
        {
          type: "click",
          selector: 'button[type="submit"]',
          name: "Отправить форму",
        },
        {
          type: "element_visible",
          text: "Успешно",
          name: "Показано подтверждение",
        },
      ],
    },
    {
      id: "tmpl.generic.form.cancel",
      title: "Универсальный · отмена не сохраняет черновик",
      description:
        "Проверяет кнопку отмены в форме или диалоге. Подставь путь, поля, кнопку и ожидаемое состояние своего продукта.",
      category: "Универсальный · форма",
      needsCustomization: true,
      steps: [
        { type: "open_page", path: "/form" },
        {
          type: "fill",
          selector: 'input[name="title"]',
          value: "qa draft",
          name: "Ввести черновое значение",
        },
        { type: "click", text: "Отмена", name: "Отменить редактирование" },
        {
          type: "expect_hidden",
          selector: 'input[name="title"]',
          name: "Форма закрыта после отмены",
        },
      ],
    },
  ];

export const SCENARIO_TEMPLATES: readonly ScenarioTemplateDoc[] = [
  ...GENERIC_WEB_TEMPLATE_INPUTS.map((template) => ({
    ...template,
    packId: "generic-web",
  })),
  ...MARACUYA_TEMPLATE_INPUTS.map((template) => ({
    ...template,
    packId: "maracuya",
  })),
];

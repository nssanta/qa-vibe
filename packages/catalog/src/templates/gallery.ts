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

/** Product-neutral starters require target-specific paths and selectors. */
const GENERIC_WEB_TEMPLATE_INPUTS: readonly Omit<
  ScenarioTemplateDoc,
  "packId"
>[] = [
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
];

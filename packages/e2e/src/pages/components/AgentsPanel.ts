import type { Locator, Page } from "@playwright/test";
import { Sidebar } from "./Sidebar";

/**
 * Вкладка «Агенты» сайдбара: список агентов (свои + системные/публичные —
 * единый плоский список, без под-вкладок «Мои/Системные» — те есть только в
 * диалоге переключателя модели/агента чата, см. `AgentTabs`/`EditChat` во
 * фронте), 3-точечное меню строки (BotModal), диалог создания/редактирования
 * агента (CreateAgent) и попап информации об агенте (InfoBot).
 *
 * Все селекторы сверены с исходником фронта (`maracuya_web/src/components/
 * ChatPage/new/{chat-sidebar,BotItem,BotModal,CreateAgent,InfoBot,
 * SideBarHeader,DeleteModal}.tsx`, ветка `dev`) и проверены живым прогоном
 * против dev-стенда — не угадывались.
 *
 * ВАЖНЫЕ РЕАЛЬНЫЕ ОСОБЕННОСТИ ПОВЕДЕНИЯ (не баги этого файла — поведение
 * продукта, подтверждено живым прогоном):
 *  - Кнопка «Сохранить» в CreateAgent НЕ закрывает диалог ни при создании,
 *    ни при редактировании (`handleSubmit` не вызывает `onClose` в ветке без
 *    `startChat`) — она лишь показывает тост-уведомление и держит диалог
 *    открытым, чтобы можно было продолжить правки. Закрывать диалог нужно
 *    отдельным кликом по кнопке «Закрыть» (`closeDialogButton()`).
 *  - Одиночный клик по строке приватного агента открывает РЕДАКТИРОВАНИЕ
 *    (`CreateAgent` с `bot`), а не попап информации — это ветка
 *    `BotItem.handlePrimaryAction` (`bot.visibility === "private"`). Попап
 *    информации (`InfoBot`) для приватного агента можно открыть только через
 *    пункт меню «Информация» — тот же компонент, что используется для
 *    публичных/системных агентов.
 *  - Строка агента использует общий класс `.mc-srow` (тот же, что и строка
 *    чата/блокнота) — искать нужно строго внутри
 *    `[data-sidebar-panel="agents"]`.
 *  - 3-точечная кнопка «Menu» скрыта до наведения (`w-0 group-hover:w-5`) —
 *    перед кликом обязателен `.hover()` на строке.
 */
export class AgentsPanel {
  private readonly sidebar: Sidebar;

  constructor(private readonly page: Page) {
    this.sidebar = new Sidebar(page);
  }

  // ── Вкладка и панель списка ────────────────────────────────────────────

  /** Открывает вкладку «Агенты» сайдбара. */
  async open(): Promise<void> {
    await this.sidebar.tab("Агенты").click();
  }

  /** Контейнер списка агентов (`data-sidebar-panel="agents"`). */
  panel(): Locator {
    return this.page.locator('[data-sidebar-panel="agents"]');
  }

  /** Все строки списка (свои + системные/публичные, единый список). */
  rows(): Locator {
    return this.panel().locator(".mc-srow");
  }

  /** Строка агента по (части) имени. */
  row(name: string | RegExp): Locator {
    return this.rows().filter({ hasText: name });
  }

  /** Пустое состояние «Агентов пока нет» (нет ни одного агента и нет поиска). */
  emptyState(): Locator {
    return this.panel().getByText("Агентов пока нет");
  }

  /** Пустой результат поиска («Ничего не найдено»). */
  noSearchResults(): Locator {
    return this.panel().getByText("Ничего не найдено");
  }

  // ── Заголовок: «Новый агент» / поиск ───────────────────────────────────

  /** Кнопка создания агента в шапке (подпись меняется на активной вкладке). */
  newAgentButton(): Locator {
    return this.page.getByRole("button", { name: "Новый агент" }).first();
  }

  /** Открывает диалог создания агента и ждёт его видимости. */
  async openCreateDialog(): Promise<void> {
    await this.newAgentButton().click();
    await this.dialog().waitFor({ state: "visible" });
  }

  /** Тумблер инлайн-поиска в шапке (общий для всех вкладок сайдбара). */
  searchToggle(): Locator {
    return this.sidebar.searchToggle();
  }

  /** Поле поиска (плейсхолдер «Поиск», общее для всех вкладок сайдбара). */
  searchInput(): Locator {
    return this.sidebar.searchInput();
  }

  /** Включает инлайн-поиск (если ещё не включён) и вводит запрос. */
  async search(query: string): Promise<void> {
    if (
      !(await this.searchInput()
        .isVisible()
        .catch(() => false))
    ) {
      await this.searchToggle().click();
    }
    await this.searchInput().fill(query);
  }

  /** Закрывает инлайн-поиск (сбрасывает запрос и сворачивает поле). */
  async clearSearch(): Promise<void> {
    if (
      await this.searchInput()
        .isVisible()
        .catch(() => false)
    ) {
      await this.searchToggle().click();
    }
  }

  // ── Строка агента: 3-точечное меню (BotModal) ──────────────────────────

  /** Кнопка «Menu» (3 точки) строки — скрыта до наведения, ховер обязателен. */
  rowMenuButton(name: string | RegExp): Locator {
    return this.row(name).getByRole("button", { name: "Menu" });
  }

  /** Наводит курсор на строку и открывает её контекстное меню. */
  async openRowMenu(name: string | RegExp): Promise<void> {
    const row = this.row(name).first();
    await row.hover();
    await row.getByRole("button", { name: "Menu" }).click();
  }

  /**
   * Пункт открытого контекстного меню строки.
   * Значения соответствуют реальным русским строкам локали (`chat.json`):
   * «Информация», «Закрепить»/«Открепить», «Копировать», «Поделиться агентом»,
   * «Редактировать» (только если приватному агенту явно включён этот режим —
   * в сайдбаре по умолчанию не используется), «Удалить».
   */
  menuItem(
    label:
      | "Информация"
      | "Закрепить"
      | "Открепить"
      | "Копировать"
      | "Поделиться агентом"
      | "Редактировать"
      | "Удалить",
  ): Locator {
    return this.page.locator(".mc-menu-item", { hasText: label });
  }

  /** Открепляет/закрепляет агента через контекстное меню строки. */
  async togglePin(name: string | RegExp): Promise<void> {
    await this.openRowMenu(name);
    const pinItem = this.menuItem("Закрепить");
    if (await pinItem.isVisible().catch(() => false)) {
      await pinItem.click();
    } else {
      await this.menuItem("Открепить").click();
    }
  }

  /**
   * Признак закреплённости агента — определяется через подпись пункта меню
   * («Открепить» показывается только для уже закреплённого агента), после
   * чего меню закрывается по Escape без изменения состояния.
   */
  async isPinned(name: string | RegExp): Promise<boolean> {
    await this.openRowMenu(name);
    const pinned = await this.menuItem("Открепить")
      .isVisible()
      .catch(() => false);
    await this.page.keyboard.press("Escape");
    return pinned;
  }

  /** Открывает попап информации об агенте через пункт меню «Информация». */
  async openInfoFromMenu(name: string | RegExp): Promise<void> {
    await this.openRowMenu(name);
    await this.menuItem("Информация").click();
  }

  /** Удаляет агента через меню строки и подтверждение в DeleteModal. */
  async deleteAgent(name: string | RegExp): Promise<void> {
    await this.openRowMenu(name);
    await this.menuItem("Удалить").click();
    await this.deleteConfirmButton().click();
  }

  // ── DeleteModal (подтверждение удаления) ───────────────────────────────

  /** Текст подтверждения удаления. */
  deleteConfirmText(): Locator {
    return this.page.getByText("Удалить этого агента навсегда?");
  }

  /**
   * Кнопка подтверждения удаления. ВНИМАНИЕ: пункт меню «Удалить» остаётся
   * смонтированным позади модалки подтверждения, поэтому на странице
   * одновременно два элемента с текстом «Удалить» — берём последний
   * (DeleteModal рендерится через портал позже в DOM-порядке).
   */
  deleteConfirmButton(): Locator {
    return this.page.getByRole("button", { name: "Удалить" }).last();
  }

  /** Кнопка отмены удаления. */
  cancelDeleteButton(): Locator {
    return this.page.getByRole("button", { name: "Отмена" });
  }

  // ── InfoBot (попап информации об агенте) ───────────────────────────────

  /**
   * Попап информации об агенте. Помечен `data-bot-modal-portal="true"`
   * безусловно (в отличие от BotModal, где атрибут появляется только в
   * портальном режиме) — в сайдбаре это надёжно отличает именно InfoBot.
   */
  infoPopup(): Locator {
    return this.page.locator('[data-bot-modal-portal="true"]');
  }

  /** Закрывает попап информации (у InfoBot нет доступной по роли кнопки закрытия — только Escape). */
  async closeInfoPopup(): Promise<void> {
    await this.page.keyboard.press("Escape");
  }

  // ── CreateAgent (диалог создания/редактирования) ───────────────────────

  /** Диалог создания/редактирования агента (`data-slot="dialog-content"`). */
  dialog(): Locator {
    return this.page.locator('[data-slot="dialog-content"]');
  }

  /** Поле имени агента (`input[name="agent-name"]`). */
  nameInput(): Locator {
    return this.page.locator('input[name="agent-name"]');
  }

  /** Поле системного промпта (плейсхолдер «Системный промпт»). */
  systemPromptInput(): Locator {
    return this.page.getByPlaceholder("Системный промпт");
  }

  /** Кнопка закрытия диалога (крестик, aria-label «Закрыть»). */
  closeDialogButton(): Locator {
    return this.dialog().getByRole("button", { name: "Закрыть" });
  }

  /**
   * Кнопка «Сохранить». НЕ закрывает диалог (см. класс-докстринг) — после
   * клика дождаться тоста (`saveSuccessToast()`/`updateSuccessToast()`) и
   * закрыть диалог отдельно через `closeDialogButton()`.
   */
  saveButton(): Locator {
    return this.dialog().getByRole("button", {
      name: "Сохранить",
      exact: true,
    });
  }

  /** Кнопка «Создать чат» — сохраняет агента и сразу создаёт с ним чат. */
  createChatButton(): Locator {
    return this.dialog().getByRole("button", {
      name: "Создать чат",
      exact: true,
    });
  }

  /** Тост успешного создания. */
  saveSuccessToast(): Locator {
    return this.page.getByText("Агент успешно сохранён");
  }

  /** Тост успешного сохранения правок. */
  updateSuccessToast(): Locator {
    return this.page.getByText("Агент успешно изменен");
  }

  /**
   * Триггеры выпадающих списков «Провайдер»/«Модель» (оба — Radix Popover,
   * `data-slot="popover-trigger"`; в DOM-порядке первый — провайдер, второй —
   * модель).
   */
  private popoverTriggers(): Locator {
    return this.dialog().locator('[data-slot="popover-trigger"]');
  }

  /** Триггер выпадающего списка провайдера. */
  providerTrigger(): Locator {
    return this.popoverTriggers().nth(0);
  }

  /** Триггер выпадающего списка модели. */
  modelTrigger(): Locator {
    return this.popoverTriggers().nth(1);
  }

  /**
   * Содержимое открытого выпадающего списка (`data-slot="popover-content"`).
   * Провайдер и модель открываются не одновременно, поэтому один и тот же
   * локатор безопасно переиспользуется для обоих.
   */
  private popoverContent(): Locator {
    return this.page.locator('[data-slot="popover-content"]');
  }

  /** Пункт списка провайдеров по подписи (общий класс `.mc-drop-item`). */
  providerOption(label: string | RegExp): Locator {
    return this.popoverContent().locator(".mc-drop-item", { hasText: label });
  }

  /** Пункт списка моделей по (части) названия. */
  modelOption(pattern: string | RegExp): Locator {
    return this.popoverContent().locator(".mc-drop-item", { hasText: pattern });
  }

  /** Заполняет имя и (опционально) системный промпт агента. */
  async fillBasics(name: string, systemPrompt?: string): Promise<void> {
    await this.nameInput().fill(name);
    if (systemPrompt !== undefined) {
      await this.systemPromptInput().fill(systemPrompt);
    }
  }

  /**
   * Выбирает провайдера и модель (первую строку списка, содержащую `pattern`).
   * Температура намеренно не трогается — дефолт (0.5) остаётся как есть.
   */
  async selectProviderAndModel(
    providerLabel: string | RegExp,
    modelPattern: string | RegExp,
  ): Promise<void> {
    await this.providerTrigger().click();
    await this.providerOption(providerLabel).first().click();
    await this.modelTrigger().click();
    await this.modelOption(modelPattern).first().click();
  }

  /** Сохраняет агента (без старта чата). Диалог остаётся открытым — см. докстринг класса. */
  async save(): Promise<void> {
    await this.saveButton().click();
  }

  /** Сохраняет агента и сразу создаёт с ним чат (диалог закрывается сам). */
  async saveAndStartChat(): Promise<void> {
    await this.createChatButton().click();
  }

  /** Закрывает диалог создания/редактирования кнопкой «Закрыть». */
  async closeDialog(): Promise<void> {
    await this.closeDialogButton().click();
  }
}

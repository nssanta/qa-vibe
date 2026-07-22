import type { Locator, Page } from "@playwright/test";

/**
 * Сайдбар: вкладки Чаты/Агенты/Папки, поиск по чатам, «Новый чат»,
 * «Настройки», список чатов и их контекстные меню.
 */
export class Sidebar {
  constructor(private readonly page: Page) {}

  /** Контейнер-оболочка сайдбара (rail 64px ↔ полная ширина). */
  shell(): Locator {
    return this.page.locator(".mc-sidebar-shell");
  }

  newChatButton(): Locator {
    return this.page.getByRole("button", { name: "Новый чат" }).first();
  }

  settingsButton(): Locator {
    return this.page.getByRole("button", { name: "Настройки" }).first();
  }

  /** Вкладка сайдбара (Чаты/Агенты/Папки). */
  tab(name: "Чаты" | "Агенты" | "Папки"): Locator {
    return this.page.getByRole("button", { name, exact: true }).first();
  }

  /**
   * Активна ли вкладка. Активную вкладку фронт отражает в URL: `?tab=agents` /
   * `?tab=folders`; «Чаты» — вкладка по умолчанию (без query-параметра).
   * Прежний маркер-атрибут `data-mc-solid` на кнопке больше НЕ проставляется
   * (проверено на dev 2026-07-21: кнопки вкладок идентичны, отличается только
   * URL), поэтому надёжный признак переключения — query `tab`.
   */
  async isTabActive(name: "Чаты" | "Агенты" | "Папки"): Promise<boolean> {
    const tab = new URL(this.page.url()).searchParams.get("tab");
    if (name === "Агенты") return tab === "agents";
    if (name === "Папки") return tab === "folders";
    return tab === null || tab === "chats"; // «Чаты» — вкладка по умолчанию
  }

  /** Поле поиска по чатам (всегда в DOM, интерактивно после раскрытия). */
  searchInput(): Locator {
    return this.page.getByPlaceholder("Поиск").first();
  }

  /**
   * Кнопка-переключатель инлайн-поиска (лупа ↔ крестик). Без accessible name
   * в разметке — якорим структурно: последняя кнопка контейнера строки шапки.
   */
  searchToggle(): Locator {
    return this.searchInput()
      .locator("..")
      .locator("..")
      .getByRole("button")
      .last();
  }

  /** Строка чата в списке по (части) названия. */
  chatItem(title: string | RegExp): Locator {
    return this.page.getByText(title).first();
  }

  /** Кнопка контекстного меню («Menu») рядом с чатом по названию. */
  chatMenuButton(title: string | RegExp): Locator {
    return this.chatItem(title)
      .locator("..")
      .getByRole("button", { name: "Menu" })
      .first();
  }

  /**
   * Иконка-переключатель свёрнутого rail. ВНИМАНИЕ: сворачивание кликом сейчас
   * сломано во фронте (onToggle не подключён в SideBarHeader) — см. fixme-тест.
   */
  collapsedRailToggle(): Locator {
    return this.page.locator('[data-tooltip-id="OpenSidebar-tooltip"]');
  }

  // ─────────────────────────────────────────────────────────────────────
  // Ниже — методы для вкладки «Чаты» (список чатов, контекстное меню
  // ChatMenu.tsx, инлайн-переименование ChatItem.tsx). Сверены с исходником
  // фронта (`maracuya_web/src/components/ChatPage/new/{chat-sidebar,
  // ChatItem,ChatMenu,DeleteModal}.tsx`, ветка `dev`, строки локали
  // `src/i18n/locales/ru/chat.json` → `sidebar.*`).
  //
  // НАХОДКА (не фиксил — метод выше, `chatMenuButton()`, уже существовал):
  // `chatMenuButton()` climbит от текстового узла заголовка чата только ОДИН
  // уровень вверх (`.locator("..")` → `.mc-srow-body`), но кнопка «Menu»
  // (`aria-label="Menu"`) в ChatItem.tsx — СОСЕД `.mc-srow-body`, а не его
  // потомок (оба — прямые дети `.mc-srow`), поэтому `getByRole` внутри такого
  // скоупа кнопку не найдёт. Новые методы ниже используют независимый путь —
  // фильтр целой строки `.mc-srow` по тексту (как `AgentsPanel.row()`), а не
  // climbing от текста заголовка.
  // ─────────────────────────────────────────────────────────────────────

  /** Все строки списка чатов (`.mc-srow` внутри `data-sidebar-panel="chats"`). */
  chatRows(): Locator {
    return this.page.locator('[data-sidebar-panel="chats"] .mc-srow');
  }

  /** Строка чата целиком (не только текст заголовка) по (части) названия. */
  chatRow(title: string | RegExp): Locator {
    return this.chatRows().filter({ hasText: title });
  }

  /**
   * Строка ТЕКУЩЕГО открытого чата (класс `is-active`, ChatItem.tsx —
   * `currentConversation?.conversation_id === chat.conversation_id`).
   *
   * НАДЁЖНЕЕ, чем адресация «первой строки списка» или по автозаголовку
   * («New chat»): на живом dev-стенде с реальным PRO-аккаунтом список
   * пересортировывается по активности (`conversationSortMs`), и параллельная
   * активность на аккаунте (другой агент/сессия, см. правила задачи) может
   * увести только что созданный чат со своей позиции ИЛИ совпасть по
   * умолчальному заголовку с чужим чатом раньше, чем асинхронно прилетит
   * сгенерированное название нашего. `is-active` не зависит от сортировки и
   * от текста заголовка — только от того, какой чат сейчас открыт в
   * основной панели, поэтому безопасен сразу после создания своего чата.
   */
  activeChatRow(): Locator {
    return this.page.locator('[data-sidebar-panel="chats"] .mc-srow.is-active');
  }

  /** Пустое состояние «У вас пока нет ни одного чата» (без активного поиска). */
  noChatsYet(): Locator {
    return this.page.getByText("У вас пока нет ни одного чата");
  }

  /**
   * Пустой результат поиска по чатам («Ничего не найдено» + подпись с
   * запросом) — показывается только когда `debouncedQuery` не пуст и
   * результатов 0 (chat-sidebar.tsx).
   */
  noChatSearchResults(): Locator {
    return this.page.getByText("Ничего не найдено", { exact: true });
  }

  /** Кнопка «Menu» (3 точки) строки чата — надёжный путь через `.mc-srow`. */
  chatRowMenuButton(title: string | RegExp): Locator {
    return this.chatRow(title).getByRole("button", { name: "Menu" });
  }

  /** Наводит курсор на строку чата и открывает её контекстное меню (ChatMenu). */
  async openChatMenu(title: string | RegExp): Promise<void> {
    const row = this.chatRow(title).first();
    await row.hover();
    await row.getByRole("button", { name: "Menu" }).click();
  }

  /**
   * Открывает контекстное меню ТЕКУЩЕГО открытого чата (`activeChatRow()`) —
   * не зависит от текста заголовка/позиции в списке, безопасно сразу после
   * создания своего чата (см. докстринг `activeChatRow()`).
   */
  async openActiveChatMenu(): Promise<void> {
    const row = this.activeChatRow();
    await row.hover();
    await row.getByRole("button", { name: "Menu" }).click();
  }

  /**
   * Начинает инлайн-переименование ТЕКУЩЕГО открытого чата через его
   * контекстное меню (см. `openActiveChatMenu()`).
   */
  async startRenameActiveChat(): Promise<void> {
    await this.openActiveChatMenu();
    await this.chatMenuItem("Переименовать чат").click();
  }

  /**
   * Переименовывает ТЕКУЩИЙ открытый чат: открывает инлайн-редактирование
   * через контекстное меню (`startRenameActiveChat`), вписывает новое
   * название и подтверждает Enter. Ждать, что заголовок применился (тост,
   * строка с новым названием), — на вызывающей стороне (см. шаг `rename_chat`
   * в `templates/registry.ts`), метод здесь только про механику ввода.
   */
  async renameActiveChat(title: string): Promise<void> {
    await this.startRenameActiveChat();
    const input = this.renameInput();
    await input.fill(title);
    await input.press("Enter");
  }

  /**
   * Удаляет ТЕКУЩИЙ открытый чат через контекстное меню и подтверждение
   * (DeleteModal). Ждать, что чат пропал, — на вызывающей стороне (см. шаг
   * `delete_chat` в `templates/registry.ts`).
   */
  async deleteActiveChat(): Promise<void> {
    await this.openActiveChatMenu();
    await this.chatMenuItem("Удалить").click();
    await this.deleteChatConfirmButton().click();
  }

  /**
   * Пункт открытого контекстного меню чата (`.mc-menu-item`, ChatMenu.tsx).
   * Подписи — реальные русские строки локали (`chat.json` → `sidebar.*`).
   */
  chatMenuItem(
    label:
      | "Закрепить этот чат"
      | "Открепить этот чат"
      | "Переименовать чат"
      | "Копировать чат"
      | "Поделиться чатом"
      | "Удалить",
  ): Locator {
    return this.page.locator(".mc-menu-item", { hasText: label });
  }

  /** Закрепляет/открепляет чат через контекстное меню строки. */
  async toggleChatPin(title: string | RegExp): Promise<void> {
    await this.openChatMenu(title);
    const pinItem = this.chatMenuItem("Закрепить этот чат");
    if (await pinItem.isVisible().catch(() => false)) {
      await pinItem.click();
    } else {
      await this.chatMenuItem("Открепить этот чат").click();
    }
  }

  /**
   * Признак закреплённости чата — иконка `Pin` (lucide-react, класс
   * `svg.lucide-pin`) рендерится в теле строки только при `chat.is_pinned`
   * (см. ChatItem.tsx). Не открывает меню — читает состояние прямо со строки.
   */
  async isChatPinned(title: string | RegExp): Promise<boolean> {
    return (await this.chatRow(title).locator("svg.lucide-pin").count()) > 0;
  }

  /** Открывает инлайн-переименование чата через контекстное меню строки. */
  async startRenameChat(title: string | RegExp): Promise<void> {
    await this.openChatMenu(title);
    await this.chatMenuItem("Переименовать чат").click();
  }

  /**
   * Инлайн-поле переименования чата (ChatItem.tsx `<Input>`, заменяет
   * заголовок строки в режиме переименования). Одновременно переименовываться
   * может только одна строка (единое состояние `renamingId` в сторе сайдбара).
   */
  renameInput(): Locator {
    return this.page.locator(
      '[data-sidebar-panel="chats"] .mc-srow-body input',
    );
  }

  /** Удаляет чат через контекстное меню строки и подтверждение в DeleteModal. */
  async deleteChat(title: string | RegExp): Promise<void> {
    await this.openChatMenu(title);
    await this.chatMenuItem("Удалить").click();
    await this.deleteChatConfirmButton().click();
  }

  /**
   * Кнопка подтверждения удаления чата (DeleteModal). Пункт меню «Удалить»
   * остаётся смонтированным позади модалки подтверждения (те же текст и
   * роль) — портал рендерится позже в DOM-порядке, поэтому берём последнюю.
   */
  deleteChatConfirmButton(): Locator {
    return this.page
      .getByRole("button", { name: "Удалить", exact: true })
      .last();
  }

  /** Кнопка отмены удаления чата. */
  cancelDeleteChatButton(): Locator {
    return this.page.getByRole("button", { name: "Отмена", exact: true });
  }

  /**
   * Пункт меню «Копировать чат» — копирует содержимое чата в буфер обмена
   * (см. `ChatMenu.handleCopyChat` → `GET /conversations/copy-chat/:id`).
   * ВАЖНО: это НЕ дублирование чата в списке — в сайдбаре новой строки не
   * появляется, копируется только текст сообщений в clipboard.
   */
  async copyChatToClipboard(title: string | RegExp): Promise<void> {
    await this.openChatMenu(title);
    await this.chatMenuItem("Копировать чат").click();
  }
}

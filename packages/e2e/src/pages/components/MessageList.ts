import type { Locator, Page } from "@playwright/test";

/**
 * Лента сообщений чата: контейнеры сообщений, последний ответ, экшены
 * сообщения (разбивка стоимости, копирование, перегенерация и т.д.).
 */
export class MessageList {
  constructor(private readonly page: Page) {}

  /** Все контейнеры сообщений (`data-chat-message-id`) в DOM-порядке. */
  containers(): Locator {
    return this.page.locator("[data-chat-message-id]");
  }

  /** Последний контейнер (обычно свежий ответ ассистента). */
  last(): Locator {
    return this.containers().last();
  }

  /** Кнопка экшена сообщения по подсказке (`data-tooltip-content`). */
  actionButton(tooltip: string, scope: Locator = this.last()): Locator {
    return scope.locator(`[data-tooltip-content="${tooltip}"]`).last();
  }

  /** Кнопка «$» — разбивка стоимости (доступна и гостю). */
  costBreakdownButton(): Locator {
    return this.page
      .locator('[data-tooltip-content="Разбивка стоимости"]')
      .last();
  }

  /** Строка «Итого» в попапе разбивки стоимости. */
  costBreakdownTotal(): Locator {
    return this.page.getByText("Итого", { exact: true });
  }

  /**
   * Пункт выпадающего меню «Ещё» (MoreActionsModal, портал в document.body):
   * «Ответить» | «Редактировать» | «Удалить» | «Перегенерировать» и т.п.
   * Ищем по точному тексту пункта, т.к. меню рендерится вне контейнера сообщения.
   */
  moreMenuItem(text: string): Locator {
    return this.page.getByText(text, { exact: true });
  }

  /**
   * Кнопка подтверждения в модалке удаления сообщения (DeleteModal), которая
   * открывается после клика на пункт «Удалить» в меню «Ещё». Скоуп по
   * `.modal-overlay-safe` отличает кнопку подтверждения от пункта меню с тем
   * же текстом.
   */
  deleteConfirmButton(): Locator {
    return this.page
      .locator(".modal-overlay-safe")
      .getByRole("button", { name: "Удалить", exact: true });
  }
}

import type { Locator, Page } from "@playwright/test";

/**
 * Переключатель модели/агента: тоггл в шапке чата и диалог выбора
 * («Change chat agent») со списком моделей и агентов.
 */
export class ModelSwitcher {
  constructor(private readonly page: Page) {}

  /** Тоггл в шапке (показывает имя активной модели/тарифа). */
  toggle(): Locator {
    return this.page.locator("button:has(> span.truncate)").first();
  }

  /** Диалог выбора модели/агента. */
  dialog(): Locator {
    return this.page.getByRole("dialog", { name: "Change chat agent" });
  }

  /** Все опции моделей/агентов в открытом диалоге (`data-bot-id`). */
  options(): Locator {
    return this.dialog().locator("button[data-bot-id]");
  }

  /** Конкретная опция по видимому названию. */
  option(name: string): Locator {
    return this.options().filter({ hasText: name });
  }

  /** Конкретная опция по `data-bot-id` (нужен, когда видимое название не уникально/неизвестно заранее). */
  optionById(botId: string): Locator {
    return this.dialog().locator(`button[data-bot-id="${botId}"]`);
  }

  /** Открывает диалог выбора. */
  async open(): Promise<void> {
    await this.toggle().click();
  }
}

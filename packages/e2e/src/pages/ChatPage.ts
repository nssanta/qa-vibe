import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { BasePage } from "./BasePage";
import { Composer } from "./components/Composer";
import { Sidebar } from "./components/Sidebar";
import { MessageList } from "./components/MessageList";
import { ModelSwitcher } from "./components/ModelSwitcher";

/**
 * Страница чата (/chat): агрегирует компоненты композера, сайдбара, ленты
 * сообщений и переключателя моделей.
 */
export class ChatPage extends BasePage {
  readonly composer: Composer;
  readonly sidebar: Sidebar;
  readonly messages: MessageList;
  readonly modelSwitcher: ModelSwitcher;

  constructor(page: Page) {
    super(page);
    this.composer = new Composer(page);
    this.sidebar = new Sidebar(page);
    this.messages = new MessageList(page);
    this.modelSwitcher = new ModelSwitcher(page);
  }

  async open(): Promise<void> {
    await this.goto("/chat");
  }

  /** Ждёт интерактивный композер (страница загружена, сессия поднята). */
  async waitReady(): Promise<void> {
    await this.composer.waitReady();
  }

  /** CTA «Войти» гостя (у залогиненного отсутствует). */
  loginCta(): Locator {
    return this.button("Войти", true).first();
  }

  /**
   * Выбирает модель/агента через переключатель (см. `ModelSwitcher`):
   * открывает диалог, кликает опцию по видимому названию и ждёт закрытия
   * диалога — признак успешного выбора (см. `tests/web/auth/chat-ops/
   * agent-switch.spec.ts`). Клик по УЖЕ выбранной модели — no-op на фронте
   * (`ChatAgentSwitcher.handleSelectBot`), поэтому диалог в этом случае не
   * закроется и шаг упадёт по таймауту — вызывающий (шаг `select_model`)
   * должен указывать модель, отличную от текущей.
   *
   * @param name Видимое название модели/агента (например «Pro» или «Air»).
   */
  async selectModel(name: string): Promise<void> {
    await this.modelSwitcher.open();
    await expect(this.modelSwitcher.dialog()).toBeVisible({ timeout: 10_000 });
    const option = this.modelSwitcher.option(name).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();
    await expect(this.modelSwitcher.dialog()).toBeHidden({ timeout: 10_000 });
  }
}

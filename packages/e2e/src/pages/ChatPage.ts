import type { Locator, Page } from "@playwright/test";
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
}

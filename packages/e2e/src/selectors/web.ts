import type { Locator, Page, Response } from "@playwright/test";
import { ChatPage } from "../pages/ChatPage";
import { LoginPage, SOCIAL_PROVIDERS } from "../pages/LoginPage";
import { SettingsPage } from "../pages/SettingsPage";

/**
 * ЛЕГАСИ-ФАСАД над ООП page-object слоем (`src/pages/*`).
 *
 * Сохраняет старый плоский API для существующих тестов; вся логика селекторов
 * живёт в страницах и компонентах. НОВЫЕ тесты пишем напрямую на
 * `ChatPage` / `LoginPage` / `SettingsPage` и их компонентах — см.
 * `src/pages/index.ts`. Новые методы сюда НЕ добавляем.
 */
export class WebApp {
  readonly chat: ChatPage;
  readonly login: LoginPage;
  readonly settings: SettingsPage;

  constructor(private readonly page: Page) {
    this.chat = new ChatPage(page);
    this.login = new LoginPage(page);
    this.settings = new SettingsPage(page);
  }

  // ── Навигация ──────────────────────────────────────────────────────────────
  async gotoChat(): Promise<void> {
    await this.chat.open();
  }

  async gotoLogin(): Promise<void> {
    await this.login.open();
  }

  async acceptCookies(): Promise<void> {
    await this.chat.acceptCookies();
  }

  // ── Чат ────────────────────────────────────────────────────────────────────
  composer(): Locator {
    return this.chat.composer.input();
  }

  sendButton(): Locator {
    return this.chat.composer.sendButton();
  }

  newChatButton(): Locator {
    return this.chat.sidebar.newChatButton();
  }

  settingsButton(): Locator {
    return this.chat.sidebar.settingsButton();
  }

  loginCta(): Locator {
    return this.chat.loginCta();
  }

  sidebarTab(name: "Чаты" | "Агенты" | "Папки"): Locator {
    return this.chat.sidebar.tab(name);
  }

  modelToggle(): Locator {
    return this.chat.modelSwitcher.toggle();
  }

  switcherDialog(): Locator {
    return this.chat.modelSwitcher.dialog();
  }

  async waitForChatReady(): Promise<void> {
    await this.chat.waitReady();
  }

  async sendMessage(text: string): Promise<void> {
    await this.chat.composer.send(text);
  }

  waitForChatAskResponse(timeoutMs = 60_000): Promise<Response> {
    return this.chat.composer.waitForAskResponse(timeoutMs);
  }

  messageContainers(): Locator {
    return this.chat.messages.containers();
  }

  lastMessage(): Locator {
    return this.chat.messages.last();
  }

  costBreakdownButton(): Locator {
    return this.chat.messages.costBreakdownButton();
  }

  costBreakdownTotal(): Locator {
    return this.chat.messages.costBreakdownTotal();
  }

  modelOptions(): Locator {
    return this.chat.modelSwitcher.options();
  }

  modelOption(name: string): Locator {
    return this.chat.modelSwitcher.option(name);
  }

  // ── Сайдбар ────────────────────────────────────────────────────────────────
  sidebarSearchInput(): Locator {
    return this.chat.sidebar.searchInput();
  }

  sidebarSearchToggle(): Locator {
    return this.chat.sidebar.searchToggle();
  }

  async isSidebarTabActive(
    name: "Чаты" | "Агенты" | "Папки",
  ): Promise<boolean> {
    return this.chat.sidebar.isTabActive(name);
  }

  sidebarShell(): Locator {
    return this.chat.sidebar.shell();
  }

  sidebarCollapsedRailToggle(): Locator {
    return this.chat.sidebar.collapsedRailToggle();
  }

  // ── Настройки / поддержка ─────────────────────────────────────────────────
  async gotoSupportSettings(): Promise<void> {
    await this.settings.openSupport();
  }

  settingsNavItem(
    name:
      | "Аккаунт и подписки"
      | "Язык"
      | "Персонализация"
      | "Документы"
      | "Поддержка и контакты",
  ): Locator {
    return this.settings.navItem(name);
  }

  supportContactButton(channel: "Telegram" | "Whatsapp" | "Email"): Locator {
    return this.settings.supportContactButton(channel);
  }

  async gotoSettings(): Promise<void> {
    await this.settings.open();
  }

  settingsTab(name: "language" | "appearance"): Locator {
    return this.settings.sectionTab(name);
  }

  languageOption(endonym: string): Locator {
    return this.settings.languageOption(endonym);
  }

  themeButton(mode: "light" | "dark"): Locator {
    return this.settings.themeButton(mode);
  }

  // ── Логин ──────────────────────────────────────────────────────────────────
  loginTitle(): Locator {
    return this.login.title();
  }

  identifierInput(): Locator {
    return this.login.identifierInput();
  }

  continueButton(): Locator {
    return this.login.submitButton();
  }

  socialButton(provider: string): Locator {
    return this.login.socialButton(provider);
  }

  otpStep(): Locator {
    return this.login.otpStep();
  }
}

export { SOCIAL_PROVIDERS };

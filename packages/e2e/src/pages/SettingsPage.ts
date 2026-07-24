import type { Locator, Page } from "@playwright/test";
import { BasePage } from "./BasePage";

/**
 * Страница настроек (/settings, секции через query `?section=…`):
 * язык, оформление (тема), поддержка и контакты.
 */
export class SettingsPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  /** Открывает настройки (доступно и гостю — RequireAuth поднимает сессию сам). */
  async open(): Promise<void> {
    await this.goto("/settings");
  }

  /** Открывает секцию поддержки напрямую (валидное имя секции — `support`). */
  async openSupport(): Promise<void> {
    await this.goto("/settings?section=support");
  }

  /** Пункт левой навигации (точное совпадение по-русски). */
  navItem(
    name:
      | "Аккаунт и подписки"
      | "Язык"
      | "Персонализация"
      | "Документы"
      | "Поддержка и контакты",
  ): Locator {
    return this.button(name, true).first();
  }

  /** Вкладка секции с RU/EN-толерантностью (язык мог быть переключён тестом). */
  sectionTab(name: "language" | "appearance"): Locator {
    const patterns: Record<"language" | "appearance", RegExp> = {
      language: /^(Язык|Language)$/,
      // Пункт «appearance» в сайдбаре фронта рендерит label sidebar.personalization
      // («Персонализация»/«Personalization»), НЕ sidebar.appearance («Оформление» —
      // мёртвый ключ). Сверено с maracuya_web SettingsSidebar.tsx (ветка dev).
      appearance: /^(Персонализация|Personalization)$/,
    };
    return this.button(patterns[name]).first();
  }

  /** Строка языка по эндониму («Русский», «English») — не зависит от UI-языка. */
  languageOption(endonym: string): Locator {
    return this.page.getByText(endonym, { exact: true }).first();
  }

  /** Кнопка темы в секции оформления (RU/EN-толерантно). */
  themeButton(mode: "light" | "dark"): Locator {
    const patterns: Record<"light" | "dark", RegExp> = {
      light: /^(Светлая|Light)$/,
      dark: /^(Тёмная|Dark)$/,
    };
    return this.button(patterns[mode]).first();
  }

  /** Кнопка канала поддержки в секции «Поддержка и контакты». */
  supportContactButton(channel: "Telegram" | "Whatsapp" | "Email"): Locator {
    return this.button(`Продолжить с ${channel}`);
  }
}

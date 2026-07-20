import type { Locator, Page } from "@playwright/test";
import { BasePage } from "./BasePage";

/** Провайдеры соц-входа на странице авторизации. */
export const SOCIAL_PROVIDERS = [
  "Google",
  "Yandex",
  "VK",
  "OK",
  "Mail",
  "Telegram",
] as const;

/**
 * Страница входа (/auth/login): шаг идентификатора, соц-кнопки и OTP-шаг.
 * ВНИМАНИЕ: сабмит отправляет реальный код на почту — в тестах не сабмитить
 * на реальных адресах без необходимости.
 */
export class LoginPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  async open(): Promise<void> {
    await this.goto("/auth/login");
  }

  title(): Locator {
    return this.page.getByRole("heading", {
      name: "Войти или создать аккаунт",
    });
  }

  identifierInput(): Locator {
    return this.page.getByPlaceholder("Введите эл.почту или телефон");
  }

  /** Кнопка сабмита идентификатора. Исторически «Продолжить», ныне «Войти». */
  submitButton(): Locator {
    return this.button(/^(Продолжить|Войти)$/);
  }

  /** Кнопка соц-входа по провайдеру (формулировки различаются между стендами). */
  socialButton(provider: string): Locator {
    return this.button(new RegExp(`(Войти через|Продолжить с)\\s+${provider}`));
  }

  /** Признак OTP-шага (кнопка «Назад» появляется вместе с полями кода). */
  otpStep(): Locator {
    return this.button("Назад");
  }

  /** Поля ввода 6-значного кода. */
  otpInputs(): Locator {
    return this.page.locator(
      'input[inputmode="numeric"], input[autocomplete="one-time-code"]',
    );
  }
}

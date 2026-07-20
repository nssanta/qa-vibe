import type { Locator, Page } from "@playwright/test";

/**
 * Базовая страница: общие примитивы навигации и утилиты, наследуется всеми
 * page-object'ами. Селекторы конкретных областей живут в компонентах
 * (`src/pages/components/*`) — страницы лишь агрегируют их.
 */
export abstract class BasePage {
  constructor(protected readonly page: Page) {}

  /** Прямой доступ к Playwright Page (для редких низкоуровневых операций). */
  get pw(): Page {
    return this.page;
  }

  /** Переход по пути с ожиданием domcontentloaded + закрытие cookie-баннера. */
  protected async goto(path: string): Promise<void> {
    await this.page.goto(path, { waitUntil: "domcontentloaded" });
    await this.acceptCookies();
  }

  /**
   * Страховка от cookie-баннера. Обычно он не рендерится (фикстура web
   * предзасеивает согласие в localStorage), эта проверка мгновенна при
   * отсутствии баннера и нужна только контекстам вне фикстуры.
   */
  async acceptCookies(): Promise<void> {
    const accept = this.page.getByRole("button", { name: "Принять" });
    if (await accept.isVisible().catch(() => false)) {
      await accept.click().catch(() => {});
    }
  }

  /** Ролевой локатор-кнопка (частый паттерн — вынесен для краткости наследников). */
  protected button(name: string | RegExp, exact = false): Locator {
    return typeof name === "string"
      ? this.page.getByRole("button", { name, exact })
      : this.page.getByRole("button", { name });
  }
}

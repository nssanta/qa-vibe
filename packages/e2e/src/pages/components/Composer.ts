import type { Locator, Page, Response } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Композер чата: поле ввода, кнопка отправки и её состояния, тумблеры
 * инструментов (поиск/папки/глубокое исследование), ожидание ответа бэкенда.
 */
export class Composer {
  constructor(private readonly page: Page) {}

  /** Поле ввода сообщения (placeholder «Помаракуем?»). */
  input(): Locator {
    return this.page.getByPlaceholder("Помаракуем?");
  }

  /** Кнопка отправки в обоих состояниях (send | generating). */
  sendButton(): Locator {
    return this.page.locator('[data-state="send"], [data-state="generating"]');
  }

  /** Кнопка отправки строго в состоянии send. */
  sendState(): Locator {
    return this.page.locator('[data-state="send"]');
  }

  /** Кнопка отправки строго в состоянии generating (идёт стрим). */
  generatingState(): Locator {
    return this.page.locator('[data-state="generating"]');
  }

  /** Тумблер инструмента в композере («поиск» | «папки» | «глубокое исследование»). */
  toolToggle(name: "поиск" | "папки" | "глубокое исследование"): Locator {
    return this.page.getByRole("button", { name, exact: true }).first();
  }

  /** Ждёт готовности композера (гость/юзер автолендится на /chat). */
  async waitReady(): Promise<void> {
    await expect(this.input()).toBeVisible({ timeout: 20_000 });
  }

  /** Печатает текст и жмёт отправку. */
  async send(text: string): Promise<void> {
    await this.input().click();
    await this.input().fill(text);
    await this.sendButton().click();
  }

  /**
   * Ожидание ответа chat-completion (`POST …/llm/user/chat/ask`).
   * Вызывать ДО клика отправки, ждать ПОСЛЕ — иначе гонка.
   */
  waitForAskResponse(timeoutMs = 60_000): Promise<Response> {
    return this.page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
      { timeout: timeoutMs },
    );
  }

  /**
   * Оболочка композера целиком (поле ввода + блок цитаты reply + тумблеры).
   * Цитата отвечаемого сообщения (имя + текст) рендерится внутри неё после
   * клика «Ответить» в экшенах сообщения — используется для проверки, что
   * цитата появилась (containsText), и исчезает после отправки/закрытия.
   */
  shell(): Locator {
    return this.page.locator(".om-inputshell");
  }
}

/**
 * Реестр исполнителей (executor-ов) шаблонных шагов кастомных сценариев.
 *
 * Схемы и метаданные шагов — общий источник истины в `@qa/catalog` (`steps.ts`).
 * Здесь живёт ТОЛЬКО исполнение: маппинг `type` → заранее написанная функция на
 * Playwright. Произвольный код из БД не исполняется — это белый список.
 *
 * Переиспользуем page-object слой (`src/pages/*`): чат-шаги ходят через Composer
 * и MessageList, а не дублируют селекторы.
 */

import { expect, type Page } from "@playwright/test";
import type { Step } from "@qa/catalog";
import { ChatPage } from "../pages/ChatPage";

/**
 * Контекст исполнения одного сценария: собирает ошибки консоли/pageerror для
 * шага `expect_no_errors`. Заводится один раз на тест.
 */
export interface StepContext {
  /** Накопленные ошибки консоли и необработанные исключения страницы. */
  readonly errors: string[];
}

/**
 * Заводит контекст исполнения и вешает слушатели ошибок на страницу.
 *
 * @param page Playwright-страница теста.
 * @returns Контекст с массивом ошибок, наполняемым по ходу сценария.
 */
export function createStepContext(page: Page): StepContext {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    // Сетевой шум загрузки ресурсов (аналитика/шрифты на dev-стенде) — не
    // ошибка приложения; настоящие сбои сети ловятся ассертами шагов.
    if (msg.text().includes("Failed to load resource")) return;
    errors.push(`console.error: ${msg.text()}`);
  });
  return { errors };
}

/**
 * Исполняет один шаг сценария на странице.
 *
 * @param page Playwright-страница (проект web-guest, baseURL = веб-фронт).
 * @param step Валидный шаг из белого списка.
 * @param ctx  Контекст исполнения сценария (ошибки для expect_no_errors).
 */
export async function executeStep(
  page: Page,
  step: Step,
  ctx: StepContext,
): Promise<void> {
  switch (step.type) {
    case "open_page": {
      await page.goto(step.path, { waitUntil: "domcontentloaded" });
      return;
    }
    case "element_visible": {
      // Смысл шага — «на странице ЕСТЬ видимый такой элемент», поэтому скрытые
      // совпадения отфильтровываем: иначе общий селектор (например `input`)
      // цепляется за первый спрятанный элемент и шаг ложно падает.
      const locator = step.selector
        ? page.locator(step.selector).filter({ visible: true })
        : page
            .getByText(step.text!, { exact: false })
            .filter({ visible: true });
      await expect(locator.first()).toBeVisible({ timeout: 15_000 });
      return;
    }
    case "click": {
      const locator = step.selector
        ? page.locator(step.selector)
        : page.getByText(step.text!, { exact: false });
      await locator.first().click();
      return;
    }
    case "fill": {
      await page.locator(step.selector).first().fill(step.value);
      return;
    }
    case "expect_text": {
      const scope = step.selector
        ? page.locator(step.selector).first()
        : page.locator("body");
      await expect(scope).toContainText(step.contains, { timeout: 15_000 });
      return;
    }
    case "expect_no_errors": {
      expect(
        ctx.errors,
        `на странице возникли ошибки: ${ctx.errors.join(" | ")}`,
      ).toEqual([]);
      return;
    }
    case "chat_ask": {
      const chat = new ChatPage(page);
      await chat.composer.waitReady();
      // Ждём ответ chat-completion: подписываемся ДО отправки (иначе гонка).
      const askResponse = chat.composer.waitForAskResponse(60_000);
      await chat.composer.send(step.message);
      const response = await askResponse;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask → ${response.status()}`,
      ).toBeTruthy();
      return;
    }
    case "chat_expect_reply": {
      const chat = new ChatPage(page);
      // Композер возвращается в состояние send после окончания стриминга.
      await expect(page.locator('[data-state="send"]')).toBeVisible({
        timeout: 60_000,
      });
      const reply = (await chat.messages.last().innerText()).trim();
      expect(
        reply.length,
        "ответ ассистента не должен быть пустым",
      ).toBeGreaterThan(0);
      if (step.minLength !== undefined) {
        expect(
          reply.length,
          `ответ короче minLength=${step.minLength}`,
        ).toBeGreaterThanOrEqual(step.minLength);
      }
      if (step.containsAny && step.containsAny.length > 0) {
        const lower = reply.toLowerCase();
        const hit = step.containsAny.some((s) =>
          lower.includes(s.toLowerCase()),
        );
        expect(
          hit,
          `ответ не содержит ни одной из подстрок: ${step.containsAny.join(", ")}`,
        ).toBeTruthy();
      }
      return;
    }
    case "wait": {
      await page.waitForTimeout(step.seconds * 1000);
      return;
    }
  }
}

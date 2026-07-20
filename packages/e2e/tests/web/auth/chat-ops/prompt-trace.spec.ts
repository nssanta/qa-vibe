import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./prompt-trace.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · просмотр промпта и agent trace", () => {
  test.beforeEach(() => requireUserAuth());

  test("«Просмотр промпта» открывает модалку с промптом", async ({ page }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос — глобальный таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    const assistantMessage = chat.messages.last();
    const viewPromptButton = chat.messages.actionButton(
      "Просмотр промпта",
      assistantMessage,
    );
    // Кнопка видна только пользователям из canPreviewPrompt-allowlist —
    // на dev открыта для реальной сессии; иначе тест сам себя скипает.
    test.skip(
      !(await viewPromptButton.isVisible().catch(() => false)),
      "«Просмотр промпта» недоступен этой сессии (canPreviewPrompt allowlist)",
    );
    await viewPromptButton.click();

    const modalHeading = page.getByText("Prompt Trace", { exact: true });
    await expect(modalHeading).toBeVisible({ timeout: 10_000 });
    // Модалка сама один раз повторяет запрос при транзиентном 404 (см.
    // PromptPreviewModal.tsx, TRANSIENT_404_RETRY_MS) — даём ей время осесть
    // и проверяем, что она не застряла в состоянии ошибки.
    await expect(
      page.getByText("Не удалось загрузить трассировку", { exact: true }),
    ).toHaveCount(0, { timeout: 10_000 });

    await page.keyboard.press("Escape");
    await expect(modalHeading).toBeHidden();
  });

  test("«Agent Trace» открывает модалку трассировки агента", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос — глобальный таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    const assistantMessage = chat.messages.last();
    const traceButton = chat.messages.actionButton(
      "Agent Trace",
      assistantMessage,
    );
    test.skip(
      !(await traceButton.isVisible().catch(() => false)),
      "«Agent Trace» недоступен этой сессии (canPreviewPrompt allowlist)",
    );
    await traceButton.click();

    const modalHeading = page.getByText("Agent Trace", { exact: true });
    await expect(modalHeading).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText("Failed to load trace data", { exact: false }),
    ).toHaveCount(0, { timeout: 10_000 });

    await page.keyboard.press("Escape");
    await expect(modalHeading).toBeHidden();
  });
});

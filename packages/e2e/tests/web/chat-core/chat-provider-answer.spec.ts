import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { flags } from "../../../src/config";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./chat-provider-answer.meta";

annotateScenario(test, meta);

test.describe("web · chat-core · смоук ответа модели-провайдера", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("модель по умолчанию отвечает непустым сообщением", async ({ page }) => {
    const app = new WebApp(page);

    const askResponse = app.waitForChatAskResponse();
    await app.sendMessage("Ответь одним словом: смоук");
    const response = await askResponse;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();

    await expect(page.locator('[data-state="send"]')).toBeVisible({
      timeout: 60_000,
    });

    const replyText = (await app.lastMessage().innerText()).trim();
    expect(
      replyText.length,
      "default-model reply should not be empty",
    ).toBeGreaterThan(0);
  });

  // Опциональный тест «переключить провайдера и повторить проверку» сюда НЕ добавлен:
  // ChatAgentSwitcher.handleSelectBot безусловно блокирует гостя через useGuestGuard
  // (открывает модалку входа) раньше любой логики выбора модели — реального переключения
  // для гостя не существует. См. web.chat-model-switcher → «выбор модели гостем открывает
  // модалку входа вместо переключения».
});

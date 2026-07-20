import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./delete-message.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · удаление сообщения", () => {
  test.beforeEach(() => requireUserAuth());

  test("удаление ответа ассистента убирает его из ленты", async ({ page }) => {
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

    const messageCountBefore = await chat.messages.containers().count();
    const assistantMessage = chat.messages.last();
    const assistantMessageId = await assistantMessage.getAttribute(
      "data-chat-message-id",
    );

    await chat.messages.actionButton("Ещё", assistantMessage).click();
    await chat.messages.moreMenuItem("Удалить").click();

    // DeleteModal: подтверждение удаления, необратимое действие.
    await expect(
      page.getByText("Удалить этот ответ навсегда?", { exact: true }),
    ).toBeVisible();
    await chat.messages.deleteConfirmButton().click();

    await expect(
      page.getByText("Сообщение успешно удалено", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });

    // Контейнер удалённого сообщения пропал из ленты (число уменьшилось на 1).
    await expect(chat.messages.containers()).toHaveCount(
      messageCountBefore - 1,
    );
    await expect(
      page.locator(`[data-chat-message-id="${assistantMessageId}"]`),
    ).toHaveCount(0);
  });
});

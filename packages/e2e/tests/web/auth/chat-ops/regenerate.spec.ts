import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./regenerate.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · перегенерация ответа", () => {
  test.beforeEach(() => requireUserAuth());

  test("кнопка «Перегенерировать» перегенерирует ответ без тоста об ошибке", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Два реальных ask-запроса подряд (отправка + перегенерация) — глобальный
    // таймаут теста (45с, playwright.config.ts) тесен для этого; поднимаем локально.
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    // Гигиена: свой новый чат, не зависим от чужого состояния.
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const firstAsk = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await firstAsk;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Проверка 1: у последнего (единственного) user-сообщения есть активная
    // кнопка «Перегенерировать» (MessageActions.isUser-ветка).
    const userMessage = chat.messages.containers().first();
    const regenerateButton = chat.messages.actionButton(
      "Перегенерировать",
      userMessage,
    );
    await expect(regenerateButton).toBeVisible();
    await expect(regenerateButton).toBeEnabled();

    const messageCountBefore = await chat.messages.containers().count();

    // Проверка 2: клик запускает новый ask-запрос, генерация успешно
    // завершается, тоста об ошибке нет, ответ не пуст.
    const regenerateAsk = chat.composer.waitForAskResponse();
    await regenerateButton.click();
    const regenerateResponse = await regenerateAsk;
    expect(
      regenerateResponse.ok(),
      `POST .../llm/user/chat/ask (regenerate) → ${regenerateResponse.status()}`,
    ).toBeTruthy();

    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    await expect(
      page.getByText("Не удалось перегенерировать сообщение", {
        exact: true,
      }),
    ).toHaveCount(0);

    // Регенерация заменяет ответ на месте — количество контейнеров сообщений
    // не должно вырасти (не добавилась новая пара сообщений).
    await expect(chat.messages.containers()).toHaveCount(messageCountBefore);

    const replyText = (await chat.messages.last().innerText()).trim();
    expect(
      replyText.length,
      "regenerated reply should not be empty",
    ).toBeGreaterThan(0);
  });
});

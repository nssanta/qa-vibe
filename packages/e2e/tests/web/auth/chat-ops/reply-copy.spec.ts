import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags, urls } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./reply-copy.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · reply-цитата и копирование сообщения", () => {
  test.beforeEach(() => requireUserAuth());

  test("«Ответить» кладёт цитату в композер, отправка с цитатой работает", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Два реальных ask-запроса подряд (отправка + ответ с цитатой) — глобальный
    // таймаут теста (45с) тесен для этого; поднимаем локально.
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const firstAsk = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await firstAsk;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    const assistantMessage = chat.messages.last();
    // Последняя непустая строка контейнера сообщения — собственно текст ответа
    // (первая строка — имя бота, дальше секундомер), используем как метку
    // цитаты, которая должна появиться в композере.
    const assistantLines = (await assistantMessage.innerText())
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const assistantReplySnippet = assistantLines[assistantLines.length - 1];
    expect(assistantReplySnippet?.length ?? 0).toBeGreaterThan(0);

    await chat.messages.actionButton("Ещё", assistantMessage).click();
    await chat.messages.moreMenuItem("Ответить").click();

    // Цитата (имя отправителя + текст) появилась в композере.
    await expect(chat.composer.shell()).toContainText(assistantReplySnippet!);

    const messageCountBefore = await chat.messages.containers().count();
    const replyAsk = chat.composer.waitForAskResponse();
    await chat.composer.send("Ок, коротко");
    const replyResponse = await replyAsk;
    expect(
      replyResponse.ok(),
      `POST .../llm/user/chat/ask (reply) → ${replyResponse.status()}`,
    ).toBeTruthy();
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Отправка с цитатой создала новую пару сообщений (user + assistant).
    await expect(chat.messages.containers()).toHaveCount(
      messageCountBefore + 2,
    );
    // Цитата исчезла из композера после отправки.
    await expect(chat.composer.shell()).not.toContainText(
      assistantReplySnippet!,
    );
  });

  test("«Копировать» на сообщении кликается без ошибок и показывает тост успеха", async ({
    page,
    context,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос — глобальный таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: urls.web,
    });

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
    await chat.messages.actionButton("Копировать", assistantMessage).click();

    await expect(
      page.getByText("Сообщение скопировано в буфер", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText("Не удалось скопировать сообщение", { exact: true }),
    ).toHaveCount(0);
  });
});

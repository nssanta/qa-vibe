import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayChats } from "./cleanupChats";
import { meta } from "./chat-delete.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-delete-";

test.describe("web · список чатов · удаление чата", () => {
  test.beforeEach(() => requireUserAuth());

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayChats(browser, NAME_PREFIX);
  });

  test("удаление через меню убирает чат из списка и не возвращает его после reload", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос — глобальный таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);

    const chatName = `${NAME_PREFIX}${Date.now()}`;

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: ок");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Уникальное имя — чтобы адресовать именно свой чат и не задеть
    // чужие/старые чаты пользователя. Адресуем СВОЙ чат через `is-active`,
    // а не «первую строку списка» (см. находку в chat-rename.spec.ts —
    // список пересортировывается по активности, параллельная активность на
    // аккаунте может увести позицию).
    await chat.sidebar.startRenameActiveChat();
    const input = chat.sidebar.renameInput();
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(chatName);
    await input.press("Enter");
    await expect(chat.sidebar.chatRow(chatName)).toBeVisible({
      timeout: 10_000,
    });

    await chat.sidebar.openChatMenu(chatName);
    await chat.sidebar.chatMenuItem("Удалить").click();

    // DeleteModal: подтверждение удаления, необратимое действие.
    await expect(
      page.getByText(`Удалить чат «${chatName}» навсегда?`, { exact: true }),
    ).toBeVisible();
    await chat.sidebar.deleteChatConfirmButton().click();

    await expect(page.getByText("Удалено", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(chat.sidebar.chatRow(chatName)).toHaveCount(0);

    await page.reload();
    await chat.waitReady();
    await expect(chat.sidebar.chatRow(chatName)).toHaveCount(0);
  });
});

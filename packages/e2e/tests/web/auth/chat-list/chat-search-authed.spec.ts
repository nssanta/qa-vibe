import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayChats } from "./cleanupChats";
import { meta } from "./chat-search-authed.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-search-";

test.describe("web · список чатов · поиск находит собственный чат", () => {
  test.beforeEach(() => requireUserAuth());

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayChats(browser, NAME_PREFIX);
  });

  test("поиск по точному имени находит чат, по мусорной строке — нет", async ({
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

    // Переименовываем в уникальное имя — иначе искать пришлось бы по
    // авто-заголовку, который не гарантированно уникален среди старых чатов
    // пользователя. Адресуем СВОЙ чат через `is-active`, а не «первую строку
    // списка» (см. находку в chat-rename.spec.ts — список пересортировывается
    // по активности, параллельная активность на аккаунте может увести позицию).
    await chat.sidebar.startRenameActiveChat();
    const input = chat.sidebar.renameInput();
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(chatName);
    await input.press("Enter");
    await expect(chat.sidebar.chatRow(chatName)).toBeVisible({
      timeout: 10_000,
    });

    try {
      await chat.sidebar.searchToggle().click();
      await expect(chat.sidebar.searchInput()).toBeVisible();
      await chat.sidebar.searchInput().fill(chatName);

      await expect(chat.sidebar.chatRow(chatName)).toBeVisible({
        timeout: 10_000,
      });

      // Мусорная строка — заведомо не встречается ни в одном чате.
      await chat.sidebar
        .searchInput()
        .fill("qa-e2e-заведомо-несуществующий-чат-000");
      await expect(chat.sidebar.chatRow(chatName)).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(chat.sidebar.noChatSearchResults()).toBeVisible({
        timeout: 10_000,
      });

      // Закрываем поиск — не оставляем побочного состояния UI.
      await chat.sidebar.searchToggle().click();
      await expect(chat.sidebar.searchInput()).toHaveValue("");
    } finally {
      await chat.sidebar.deleteChat(chatName).catch(() => {});
    }
  });
});

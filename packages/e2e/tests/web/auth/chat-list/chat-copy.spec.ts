import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags, urls } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayChats } from "./cleanupChats";
import { meta } from "./chat-copy.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-copy-";

test.describe("web · список чатов · копирование чата", () => {
  test.beforeEach(() => requireUserAuth());

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayChats(browser, NAME_PREFIX);
  });

  test("«Копировать чат» кладёт содержимое в буфер обмена (не дублирует чат в списке)", async ({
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

    // Адресуем СВОЙ чат через `is-active`, а не «первую строку списка» (см.
    // находку в chat-rename.spec.ts — список пересортировывается по
    // активности, параллельная активность на аккаунте может увести позицию).
    await chat.sidebar.startRenameActiveChat();
    const input = chat.sidebar.renameInput();
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(chatName);
    await input.press("Enter");
    await expect(chat.sidebar.chatRow(chatName)).toBeVisible({
      timeout: 10_000,
    });

    try {
      const rowCountBefore = await chat.sidebar.chatRows().count();

      await chat.sidebar.copyChatToClipboard(chatName);

      await expect(
        page.getByText("Чат скопирован", { exact: true }),
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByText("Не удалось скопировать чат", { exact: true }),
      ).toHaveCount(0);

      // Реальное поведение (см. finding в мете): копирование НЕ создаёт
      // вторую строку чата — количество строк списка не выросло.
      await expect(chat.sidebar.chatRows()).toHaveCount(rowCountBefore);

      // Буфер обмена реально содержит текст чата (не пуст).
      const clipboardText = await page.evaluate(() =>
        navigator.clipboard.readText(),
      );
      expect(clipboardText.trim().length).toBeGreaterThan(0);
    } finally {
      await chat.sidebar.deleteChat(chatName).catch(() => {});
    }
  });
});

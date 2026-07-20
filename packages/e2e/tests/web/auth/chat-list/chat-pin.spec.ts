import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayChats } from "./cleanupChats";
import { meta } from "./chat-pin.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-pin-";

test.describe("web · список чатов · закрепление чата", () => {
  test.beforeEach(() => requireUserAuth());

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayChats(browser, NAME_PREFIX);
  });

  test("закрепление и открепление чата видно в сайдбаре", async ({ page }) => {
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

    // Своё уникальное имя — чтобы дальше однозначно адресовать именно этот
    // чат (а не гадать по авто-заголовку) и не задеть чужие/старые чаты.
    // Адресуем СВОЙ чат через `is-active`, а не «первую строку списка» —
    // на живом dev-стенде список пересортировывается по активности, и
    // параллельная активность на аккаунте может увести позицию (см. находку
    // в chat-rename.spec.ts).
    await chat.sidebar.startRenameActiveChat();
    const input = chat.sidebar.renameInput();
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(chatName);
    await input.press("Enter");
    await expect(chat.sidebar.chatRow(chatName)).toBeVisible({
      timeout: 10_000,
    });

    try {
      expect(
        await chat.sidebar.isChatPinned(chatName),
        "свежесозданный чат не должен быть закреплён",
      ).toBe(false);

      await chat.sidebar.toggleChatPin(chatName);
      await expect(async () => {
        expect(await chat.sidebar.isChatPinned(chatName)).toBe(true);
      }).toPass({ timeout: 10_000 });

      // Пункт меню сменил подпись на «Открепить этот чат».
      await chat.sidebar.openChatMenu(chatName);
      await expect(
        chat.sidebar.chatMenuItem("Открепить этот чат"),
      ).toBeVisible();
      await page.keyboard.press("Escape");

      await chat.sidebar.toggleChatPin(chatName);
      await expect(async () => {
        expect(await chat.sidebar.isChatPinned(chatName)).toBe(false);
      }).toPass({ timeout: 10_000 });

      await chat.sidebar.openChatMenu(chatName);
      await expect(
        chat.sidebar.chatMenuItem("Закрепить этот чат"),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    } finally {
      // Гигиена: удаляем чат независимо от исхода проверок выше.
      await chat.sidebar.deleteChat(chatName).catch(() => {});
    }
  });
});

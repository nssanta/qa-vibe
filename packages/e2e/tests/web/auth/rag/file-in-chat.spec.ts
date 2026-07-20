import type { Page } from "@playwright/test";
import { test, requireUserAuth } from "../../../../src/fixtures/web";
import { blockAnalytics } from "../../../../src/net";
import { storageState } from "../../../../src/config";
import { ChatPage, AttachmentPicker } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./file-in-chat.meta";
import { askForCodeWord, QA_FACTS_FILE, QA_FACTS_FILE_NAME } from "./support";

annotateScenario(test, meta);

/**
 * `serial`: оба теста работают с ОДНИМ и тем же диалогом. Страница создаётся
 * один раз в `beforeAll` (не через фикстуру `page`, которая давала бы новую
 * вкладку/контекст на тест) — тесты продолжают её переиспользовать через
 * замыкание, поэтому `currentConversation`, персистящийся zustand'ом в
 * localStorage той же страницы, доживает от первого теста ко второму.
 */
test.describe.serial("web · auth · rag · вложение файла в чате", () => {
  test.beforeEach(() => requireUserAuth());

  let page: Page;
  let chat: ChatPage;
  let attachments: AttachmentPicker;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ storageState: storageState.user });
    // Та же страховка от cookie-баннера, что даёт фикстура `page` из
    // src/fixtures/web — воспроизводим вручную, т.к. страница тут не из неё.
    await page.addInitScript(() =>
      localStorage.setItem("cookieConsentAccepted", "true"),
    );
    await blockAnalytics(page);
    chat = new ChatPage(page);
    attachments = new AttachmentPicker(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("файл сразу отвечает на вопрос по содержимому после прикрепления", async () => {
    await chat.open();
    await chat.waitReady();

    // Гарантированно свежий диалог — не полагаемся на то, что было открыто
    // раньше (авторизованный пользователь не ограничен одним чатом).
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    await attachments.attach(QA_FACTS_FILE);
    await attachments.waitUploaded(QA_FACTS_FILE_NAME);

    await askForCodeWord(chat);
  });

  test("повторный вопрос по файлу в том же диалоге тоже получает кодовое слово", async () => {
    // Та же страница/localStorage, что и в предыдущем тесте — реload
    // восстанавливает currentConversation с уже прикреплённым файлом без
    // явной навигации по conversation_id.
    await chat.open();
    await chat.waitReady();

    await askForCodeWord(chat);
  });
});

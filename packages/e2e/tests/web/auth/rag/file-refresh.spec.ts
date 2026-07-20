import { test, requireUserAuth } from "../../../../src/fixtures/web";
import { ChatPage, AttachmentPicker } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./file-refresh.meta";
import { askForCodeWord, QA_FACTS_FILE, QA_FACTS_FILE_NAME } from "./support";

annotateScenario(test, meta);

test.describe("web · auth · rag · вложение файла переживает reload", () => {
  test.beforeEach(() => requireUserAuth());

  // @quarantine: устойчивость связки «reload → восстановление диалога →
  // ответ модели по файлу» не перепроверялась многократно на момент написания
  // (см. file-refresh.meta.ts). Исключён из дефолтного прогона playwright.config.ts
  // (grepInvert по /@quarantine/); вернуть — QA_INCLUDE_QUARANTINE=1.
  test("после reload вопрос по файлу всё ещё отвечается @quarantine", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    const attachments = new AttachmentPicker(page);

    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    await attachments.attach(QA_FACTS_FILE);
    await attachments.waitUploaded(QA_FACTS_FILE_NAME);

    await askForCodeWord(chat);

    await page.reload({ waitUntil: "domcontentloaded" });
    await chat.waitReady();

    await askForCodeWord(chat);
  });
});

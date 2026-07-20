import { statSync } from "node:fs";
import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./download-message.meta";

annotateScenario(test, meta);

test.describe("web · misc · скачивание сообщения", () => {
  test.beforeEach(() => requireUserAuth());

  test("«Скачать» на ответе ассистента: экспорт PDF и Word — непустой файл, ожидаемое расширение", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask + два реальных экспорта (PDF, Word) — глобальный таймаут
    // теста (45с) тесен; поднимаем локально.
    test.setTimeout(120_000);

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
    const downloadButton = chat.messages.actionButton(
      "Скачать",
      assistantMessage,
    );
    await expect(downloadButton).toBeVisible();

    // DownloadModal рендерится порталом в document.body — пункты меню ищем
    // по всей странице, роль/точный текст (chat.json → exportPdf/exportWord).
    const pdfOption = page.getByRole("button", {
      name: "PDF (.pdf)",
      exact: true,
    });
    const wordOption = page.getByRole("button", {
      name: "Word (.docx)",
      exact: true,
    });
    const successToast = page.getByText("Экспорт успешно создан", {
      exact: true,
    });
    const failureToast = page.getByText("Не удалось экспортировать сообщение", {
      exact: true,
    });

    // ── PDF ──────────────────────────────────────────────────────────────
    await downloadButton.click();
    await expect(pdfOption).toBeVisible();
    const pdfDownload = page.waitForEvent("download");
    await pdfOption.click();
    const pdf = await pdfDownload;
    await expect(successToast.last()).toBeVisible({ timeout: 15_000 });
    await expect(failureToast).toHaveCount(0);

    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/i);
    const pdfPath = await pdf.path();
    expect(pdfPath, "скачанный PDF должен сохраниться на диск").not.toBeNull();
    expect(statSync(pdfPath!).size).toBeGreaterThan(0);

    // Ждём разблокировки кнопки (isExporting=false) перед следующим экспортом.
    await expect(downloadButton).toBeEnabled({ timeout: 15_000 });

    // ── Word ─────────────────────────────────────────────────────────────
    await downloadButton.click();
    await expect(wordOption).toBeVisible();
    const wordDownload = page.waitForEvent("download");
    await wordOption.click();
    const word = await wordDownload;
    await expect(successToast.last()).toBeVisible({ timeout: 15_000 });
    await expect(failureToast).toHaveCount(0);

    // normalizeFilenameForBlob (downloadBlob.ts) переименовывает .doc → .docx
    // при OpenXML-содержимом, но фолбэк-имя export.docx делает это избыточным —
    // проверяем оба варианта на случай смены бэкендом content-disposition.
    expect(word.suggestedFilename()).toMatch(/\.docx?$/i);
    const wordPath = await word.path();
    expect(
      wordPath,
      "скачанный Word должен сохраниться на диск",
    ).not.toBeNull();
    expect(statSync(wordPath!).size).toBeGreaterThan(0);
  });
});

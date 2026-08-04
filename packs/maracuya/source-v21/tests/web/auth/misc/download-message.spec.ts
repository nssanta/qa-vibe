import { statSync, rmSync } from 'node:fs';
import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { solidPng } from '../../../../src/visionCheck';
import { uploadedFile } from '../../../../src/uploads';

// Not in WebApp — needed only by this export flow, kept local per the port guide.

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await
 * it AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

/** Wait for the bulk file-upload response the composer's attach flow hits. */
function waitForUploadResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 30_000 },
  );
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

test.describe('web · прочее · экспорт сообщения при скачивании', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('ответ ассистента, "Скачать": PDF, Word и LaTeX экспортируют непустой файл с ожидаемым расширением', async ({
    page,
  }) => {
    requireSpendAllowed(); // real ask + three real exports (PDF, Word, LaTeX)
    // A real ask + three real exports don't fit the global 45s test timeout.
    test.setTimeout(150_000);

    const app = new WebApp(page);
    await app.startNewChat();

    const composer = app.composer();
    await composer.click();
    await composer.fill('Ответь одним словом: тест');
    const ask = waitForAskResponse(page);
    await app.sendButton().click();
    await ask;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const assistantMessage = lastMessage(page);
    const downloadButton = assistantMessage.locator('[data-tooltip-content="Скачать"]').last();
    await expect(downloadButton).toBeVisible();

    // DownloadModal renders via a portal into document.body — menu items are
    // matched page-wide by role/exact text (chat.json → exportPdf/exportWord/exportLatex).
    const pdfOption = page.getByRole('button', { name: 'PDF (.pdf)', exact: true });
    const wordOption = page.getByRole('button', { name: 'Word (.docx)', exact: true });
    const latexOption = page.getByRole('button', { name: 'LaTeX (.tex)', exact: true });
    const successToast = page.getByText('Экспорт успешно создан', { exact: true });
    const failureToast = page.getByText('Не удалось экспортировать сообщение', { exact: true });

    // ── PDF ──────────────────────────────────────────────────────────────
    await downloadButton.click();
    await expect(pdfOption).toBeVisible();
    const pdfDownload = page.waitForEvent('download');
    await pdfOption.click();
    const pdf = await pdfDownload;
    await expect(successToast.last()).toBeVisible({ timeout: 15_000 });
    await expect(failureToast).toHaveCount(0);

    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/i);
    const pdfPath = await pdf.path();
    expect(pdfPath, 'the downloaded PDF must land on disk').not.toBeNull();
    expect(statSync(pdfPath!).size).toBeGreaterThan(0);

    // Wait for the button to unlock (isExporting=false) before the next export.
    await expect(downloadButton).toBeEnabled({ timeout: 15_000 });

    // ── Word ─────────────────────────────────────────────────────────────
    await downloadButton.click();
    await expect(wordOption).toBeVisible();
    const wordDownload = page.waitForEvent('download');
    await wordOption.click();
    const word = await wordDownload;
    await expect(successToast.last()).toBeVisible({ timeout: 15_000 });
    await expect(failureToast).toHaveCount(0);

    // normalizeFilenameForBlob (downloadBlob.ts) renames .doc → .docx for
    // OpenXML content, but the export.docx fallback name makes this moot —
    // accept both in case the backend's content-disposition ever changes.
    expect(word.suggestedFilename()).toMatch(/\.docx?$/i);
    const wordPath = await word.path();
    expect(wordPath, 'the downloaded Word file must land on disk').not.toBeNull();
    expect(statSync(wordPath!).size).toBeGreaterThan(0);

    // Wait for the button to unlock (isExporting=false) before the next export.
    await expect(downloadButton).toBeEnabled({ timeout: 15_000 });

    // ── LaTeX ────────────────────────────────────────────────────────────
    await downloadButton.click();
    await expect(latexOption).toBeVisible();
    const latexDownload = page.waitForEvent('download');
    await latexOption.click();
    const latex = await latexDownload;
    await expect(successToast.last()).toBeVisible({ timeout: 15_000 });
    await expect(failureToast).toHaveCount(0);

    // The backend renders LaTeX via pandoc and returns a plain .tex file
    // (conversations-service exporter) — no docx-style rename to account for,
    // unlike the Word branch above.
    expect(latex.suggestedFilename(), 'скачанный файл LaTeX должен иметь расширение .tex').toMatch(/\.tex$/i);
    const latexPath = await latex.path();
    expect(latexPath, 'скачанный файл LaTeX должен сохраниться на диск').not.toBeNull();
    expect(statSync(latexPath!).size, 'скачанный файл LaTeX не должен быть пустым').toBeGreaterThan(0);
    rmSync(latexPath!, { force: true });
  });

  test('сообщение с картинкой, клик по вложению: открывается превью и кнопка "Download" скачивает файл', async ({
    page,
  }) => {
    requireSpendAllowed(); // real ask with an attached image (no image GENERATION involved — cheap & stable)
    // Upload + a real ask + waiting out generation don't fit the global 45s test timeout.
    test.setTimeout(90_000);

    const app = new WebApp(page);
    await app.startNewChat();

    // A synthetic PNG built in-code (src/visionCheck.ts), not a fixture file on
    // disk — nothing to keep in the repo, and no image GENERATION involved.
    // 400px, NOT a few pixels: the preview modal sizes its container to the
    // image and clips it (`overflow-hidden`, MessageBubble.tsx:293), while the
    // toolbar with the Download button sits INSIDE that container at
    // `top-4 right-4`. With an 8px image the container is smaller than the
    // 40px buttons, so the toolbar is effectively unreachable and the click
    // lands on the backdrop instead ("intercepts pointer events") — which is
    // exactly how this test failed on its first prod run.
    const uploadResponsePromise = waitForUploadResponse(page);
    await app.chatFileInput().setInputFiles({
      name: 'e2e-download-image.png',
      mimeType: 'image/png',
      buffer: solidPng(400, [40, 150, 90]),
    });
    const uploadResponse = await uploadResponsePromise;
    expect(
      uploadResponse.ok(),
      `загрузка изображения должна пройти успешно, а сервер ответил ${uploadResponse.status()}`,
    ).toBeTruthy();
    const attachedImage = await uploadedFile(uploadResponse, 'e2e-download-image.png');

    // Same readiness gate as src/visionCheck.ts: the send button stays disabled
    // until the composer commits the upload, so sending too early would post the
    // question with no image attached at all. SelectedAttachments.tsx renders an
    // image attachment as <img alt="attachment"> once its preview exists.
    const attachmentChip = page.locator('img[alt="attachment"]').first();
    await expect(attachmentChip, 'превью вложения должно появиться в поле ввода').toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 30_000 });

    const composer = app.composer();
    await composer.click();
    await composer.fill('Ответь одним словом: тест');
    const sendButton = page.locator('[data-state="send"]');
    await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
      timeout: 30_000,
    });

    const ask = waitForAskResponse(page);
    await sendButton.click();
    await ask;
    await expect(generatingState(page)).toHaveCount(0, { timeout: 30_000 });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    // The picture now in the transcript is the USER's OWN sent attachment, not
    // the assistant's reply. Unlike the composer's pre-send preview (a real
    // `<img alt="attachment">` thumbnail, asserted above) a user-sent image in
    // the transcript renders as a plain file chip — icon + filename via
    // UploadedFileRow, no thumbnail <img> at all (confirmed against maracuya_web
    // dev: MessageBubble.tsx's "User message" branch feeds msg.images through
    // UploadedFileRow, same as msg.files; only an ASSISTANT-returned image uses a
    // real <img> grid). So the attachment is matched by its filename text, not by
    // an img locator. Scoped to [data-chat-message-id] against the same
    // avatar-ambiguity concern noted in tests/tiers/pro-image.spec.ts.
    const imageChip = page.locator('[data-chat-message-id]').getByText(attachedImage.name, { exact: true }).first();
    await expect(
      imageChip,
      'отправленное изображение должно появиться вложением в собственном сообщении пользователя',
    ).toBeVisible({ timeout: 15_000 });
    await imageChip.click();

    // Fullscreen preview modal (MessageBubble.tsx:294-410) — its buttons carry
    // hardcoded English `title`s regardless of UI locale. A missing "Download"
    // button here means the click did not open the preview at all — fail loudly
    // instead of letting a later step misreport the cause.
    const downloadButton = page.getByTitle('Download', { exact: true }).first();
    await expect(
      downloadButton,
      'клик по вложению-картинке должен открыть полноэкранный preview-модал с кнопкой title="Download"',
    ).toBeVisible({ timeout: 15_000 });

    const imageDownloadPromise = page.waitForEvent('download');
    await downloadButton.click();
    const imageDownload = await imageDownloadPromise;

    // downloadBlobFromUrl (downloadBlob.ts) names the preview download "image.png"
    // unless the response's Content-Disposition overrides it — either way the
    // source file is the PNG that was uploaded, so the extension is guaranteed.
    expect(imageDownload.suggestedFilename(), 'скачанный файл изображения должен иметь расширение .png').toMatch(
      /\.png$/i,
    );
    const imagePath = await imageDownload.path();
    expect(imagePath, 'скачанный файл изображения должен сохраниться на диск').not.toBeNull();
    expect(statSync(imagePath!).size, 'скачанный файл изображения не должен быть пустым').toBeGreaterThan(0);
    rmSync(imagePath!, { force: true });
  });
});

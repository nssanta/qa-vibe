import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth, requireSpendAllowed } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

import { CODE_WORD, DOCUMENT, DOC_QUESTION } from '../../../../src/ragDoc';
import { bodyCarriesFile, uploadedFile, type UploadedFile } from '../../../../src/uploads';

/**
 * Attachment reading on the PLUS model. PLUS resolves attachments through the
 * vector index (context_rag), so it only ever sees what RAG managed to ingest;
 * PRO instead reads the file with a tool directly, bypassing the index. That is
 * why the SAME document can be read on PRO and not on PLUS — see the control
 * spec tests/tiers/pro-doc-read.spec.ts. Red here + green there therefore points
 * at ingestion, not at the file format or the upload (on 2026-07-27 the cause was
 * a live qdrant dimension mismatch that failed every ingest).
 */
const QUESTION = DOC_QUESTION;

async function attachFacts(page: Page, app: WebApp, name: string): Promise<UploadedFile> {
  const upload = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
    // Generous: on a slow tester connection even a small upload can crawl.
    { timeout: 120_000 },
  );
  await app.chatFileInput().setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(DOCUMENT, 'utf8'),
  });
  const response = await upload;
  expect(response.ok(), `upload → ${response.status()}`).toBeTruthy();
  // .first(): the filename can briefly render twice (progress row + composer
  // chip); strict mode would throw "resolved to 2 elements" instead of waiting.
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 120_000 });
  // The pause stays. Waiting for [data-state="send"] to enable is NOT a
  // substitute here: canSend in the product is `hasInputText || uploads.some(
  // isValidComposerUpload)` (maracuya_web composerSend.ts / InputBlock.tsx:426),
  // so typing the question alone enables the button while the composer has not
  // yet committed the uploaded file — replacing this pause with that wait made
  // the ask body go out as `"files":[]` on live prod. The send-enabled check in
  // askAndReadFinal() below is kept as an extra guard, not as a replacement.
  await page.waitForTimeout(750);
  // The composer can DROP an already-uploaded file after the fact: chat-main.tsx
  // clears uploads from an effect keyed on virtualNewChatDraft?.clientId
  // (maracuya_web chat-main.tsx:1336-1341), which lands asynchronously after
  // "Новый чат" — well after waitForChatReady() said the composer was up. Re-check
  // AFTER the settle pause so a wiped attachment fails here, naming the real
  // cause, instead of surfacing later as an opaque `"files":[]` ask body.
  await expect(
    page.getByText(name, { exact: true }).first(),
    'композер потерял вложение уже после загрузки — файл не доедет до ask',
  ).toBeVisible({ timeout: 10_000 });
  return uploadedFile(response, name);
}

/** The last message bubble in the feed. */
function lastMessage(page: Page) {
  return page.locator('[data-chat-message-id]').last();
}

/**
 * Ask the control question and return BOTH the final answer and whether the
 * outgoing request actually carried the attachment. Without the second half a
 * red test cannot tell "the composer never sent the file" (harness/frontend)
 * from "the model was given no file content" (backend).
 */
async function askAndReadFinal(
  page: Page,
  app: WebApp,
  attached: UploadedFile,
): Promise<{ text: string; sentFile: boolean; body: string }> {
  // Readiness signal instead of a fixed pause (src/visionCheck.ts): the app
  // commits the uploaded file a moment after the upload response and keeps
  // [data-state="send"] disabled until then — sending too early would post
  // QUESTION with no file attached.
  const sendButton = page.locator('[data-state="send"]');
  await app.composer().click();
  await app.composer().fill(QUESTION);
  await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
    timeout: 60_000,
  });
  // Last check before the click, so a failure can name WHICH half broke. The
  // composer is known to drop attachments behind the user's back (see the
  // attach helper above and tests/web/auth/attachments/composer-survives-tab-switch.spec.ts):
  //   chip gone here            → the composer wiped the file before sending;
  //   chip here but files: []   → the chip and the outgoing state disagree.
  // Without this split both look identical in the report — an ask body with an
  // empty files[] and no clue why.
  await expect(
    page.getByText(attached.name, { exact: true }).first(),
    'вложение должно быть на месте в момент отправки',
  ).toBeVisible({ timeout: 10_000 });

  const askRequest = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
    { timeout: 120_000 },
  );
  const ask = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(response.url()).pathname),
    { timeout: 120_000 },
  );
  await sendButton.click();
  const body = (await askRequest).postData() ?? '';
  const sentFile = bodyCarriesFile(body, attached);
  await ask;
  // Wait for the stream to actually FINISH instead of a fixed pause: RAG-backed
  // answers routinely take longer than any hardcoded delay, and reading early
  // returned the still-running "thinking…" placeholder as if it were the answer.
  const generating = page.locator('[data-state="generating"]');
  await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
  await expect(generating, 'генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
  await page.waitForTimeout(500); // let the final chunk render
  // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
  await app.assertDailyLimitNotReached();
  return { text: (await lastMessage(page).innerText()).trim(), sentFile, body };
}

test.describe('web · RAG · модель PLUS читает приложенный TXT', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    requireSpendAllowed();
    // Upload + RAG indexing + a long grounded answer — the slowest chat flow.
    test.setTimeout(360_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.ensureModel('PLUS');
    await app.startNewChat();
  });

  test('свежий TXT используется моделью', async ({ page }) => {
    const app = new WebApp(page);
    const attached = await attachFacts(page, app, 'e2e-known-rag-fresh.txt');
    const { text, sentFile, body } = await askAndReadFinal(page, app, attached);
    expect(
      sentFile,
      `запрос ask должен нести приложенный файл (${attached.id || attached.name}); тело: ${body.slice(0, 300)}`,
    ).toBeTruthy();
    expect(text, 'модель должна назвать кодовое слово из файла').toContain(CODE_WORD);
  });

  test('TXT остаётся доступен модели после F5', async ({ page }) => {
    const app = new WebApp(page);
    const attached = await attachFacts(page, app, 'e2e-known-rag-refresh.txt');

    // SEND first, then reload. A chat opened via "Новый чат" does not exist on
    // the server until its first message: reloading there lands back on /chat and
    // opens some OTHER (last active) conversation, so the attachment is gone and
    // the test measures nothing. Sending makes the conversation real (its id goes
    // into the URL) and puts the file into its history, which is what "survives
    // F5" is supposed to mean.
    const first = await askAndReadFinal(page, app, attached);
    expect(
      first.sentFile,
      `первый запрос ask должен нести приложенный файл (${attached.id || attached.name}); тело: ${first.body.slice(0, 300)}`,
    ).toBeTruthy();
    // Identify the conversation by a message in it, NOT by the URL: the app keeps
    // the address at /chat and switches conversations client-side, so the URL says
    // nothing about where a reload lands.
    const anchorId = await lastMessage(page).getAttribute('data-chat-message-id');
    expect(anchorId, 'отправленное сообщение должно иметь id').toBeTruthy();

    // 'commit' avoids stalling on the SPA bundle here (domcontentloaded only
    // proves the raw HTML parsed); waitForChatReady() below already re-navigates
    // if the composer never shows.
    await page.reload({ waitUntil: 'commit' });
    await app.waitForChatReady();
    await expect(
      page.locator(`[data-chat-message-id="${anchorId}"]`),
      'после перезагрузки должен открыться ТОТ ЖЕ чат (иначе вложение проверять не на чем)',
    ).toBeVisible({ timeout: 60_000 });

    const { text } = await askAndReadFinal(page, app, attached);
    expect(text, 'после F5 модель должна назвать кодовое слово из файла в истории чата').toContain(CODE_WORD);
  });
});

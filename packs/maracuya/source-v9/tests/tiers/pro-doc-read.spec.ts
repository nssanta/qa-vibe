import type { Page } from '@playwright/test';
import { test, expect, requireTierAuth, requireSpendAllowed } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { CODE_WORD, DOCUMENT, DOC_QUESTION } from '../../src/ragDoc';
import { bodyCarriesFile, uploadedFile, type UploadedFile } from '../../src/uploads';

/**
 * CONTROL half of the attachment matrix. The very same document that the PLUS
 * spec sends (tests/web/auth/rag/rag-attachment.spec.ts) is sent here on the PRO
 * model, which reads it correctly on live prod. Keeping both sides in the suite
 * is what makes the failure diagnosable: PRO green + PLUS red means the defect
 * lives in the PLUS model path (no tool executor there), NOT in the file format
 * or in the upload. If this control ever goes red too, the breakage is global.
 *
 * Runs ONLY in the web-pro project (excluded elsewhere in playwright.config.ts).
 */

async function attachDocument(page: Page, app: WebApp, name: string): Promise<UploadedFile> {
  const upload = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
    { timeout: 120_000 },
  );
  await app.chatFileInput().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(DOCUMENT, 'utf8') });
  const response = await upload;
  expect(response.ok(), `upload → ${response.status()}`).toBeTruthy();
  // .first(): the filename can briefly render twice (progress row + composer
  // chip); strict mode would throw "resolved to 2 elements" instead of waiting.
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 120_000 });
  // The pause stays: the product's canSend is `hasInputText || uploads.some(
  // isValidComposerUpload)` (maracuya_web composerSend.ts / InputBlock.tsx:426),
  // so a typed prompt enables the send button before the composer has committed
  // the uploaded file. Waiting on the button INSTEAD of pausing sent the ask
  // body out as `"files":[]` on live prod; the button wait below is an extra
  // guard on top of this pause, not a replacement for it.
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

/** Select the platform's Pro model ("PRO (beta)" in the live catalog). */
async function selectProModel(page: Page, app: WebApp): Promise<string> {
  await app.openAgentSwitcher();
  const options = app.switcherDialog().locator('button[data-bot-id]');
  // Same race as WebApp.ensureModel(): the catalog can still be loading when the
  // dialog opens, and count() taken immediately can see zero rows and skip the
  // loop, throwing PRO_MODEL_NOT_FOUND before any model had a chance to render.
  const loaded = await options
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const count = loaded ? await options.count() : 0;
  const seen: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const firstLine = (await option.innerText()).trim().split('\n')[0]!.trim();
    seen.push(firstLine);
    if (!/^pro\b/i.test(firstLine)) continue;
    const selected = await app.trySelectModelOption(option);
    expect(selected, '[PRO_MODEL_GATED] аккаунт Pro должен выбирать модель Pro без апселла').toBeTruthy();
    return firstLine;
  }
  await page.keyboard.press('Escape');
  throw new Error(`[PRO_MODEL_NOT_FOUND] нет модели "Pro…" в переключателе; строки: ${seen.join(' | ')}`);
}

test.describe('tier · Pro · чтение приложенного документа', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(360_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.startNewChat();
  });

  test('модель Pro читает приложенный TXT и называет кодовое слово', async ({ page }) => {
    requireSpendAllowed(); // real upload + real completion
    const app = new WebApp(page);
    const label = await selectProModel(page, app);
    const attached = await attachDocument(page, app, 'e2e-pro-doc.txt');

    // Readiness signal instead of a fixed pause (src/visionCheck.ts): the app
    // commits the uploaded file a moment after the upload response and keeps
    // [data-state="send"] disabled until then — sending too early would post
    // the question with no file attached.
    const sendButton = page.locator('[data-state="send"]');
    await app.composer().click();
    await app.composer().fill(DOC_QUESTION);
    await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
      timeout: 60_000,
    });

    const askRequest = page.waitForRequest(
      (request) =>
        request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
      { timeout: 120_000 },
    );
    await sendButton.click();
    const sentFile = bodyCarriesFile((await askRequest).postData() ?? '', attached);
    expect(sentFile, `запрос ask должен нести именно этот файл (${attached.id || attached.name})`).toBeTruthy();

    const generating = page.locator('[data-state="generating"]');
    await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
    await expect(generating, 'генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await page.waitForTimeout(500);
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const answer = (await page.locator('[data-chat-message-id]').last().innerText()).trim();
    expect(
      answer,
      `модель "${label}" должна прочитать приложенный TXT и назвать кодовое слово; ответ: ${answer.slice(0, 300)}`,
    ).toContain(CODE_WORD);
  });
});

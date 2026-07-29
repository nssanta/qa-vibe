import { test, expect, requireUserAuth, requireSpendAllowed } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

/**
 * CSV attachment routing: the composer must (1) forward the exact uploaded file
 * identity into the `ask` request, and (2) not fire `ask` while an upload is
 * still IN PROGRESS. Ported from the A suite's
 * `tests/web/auth/attachments/current-csv-routing.spec.ts`.
 *
 * A mocked the whole network (both `files/upload/bulk` and `llm/user/chat/ask`)
 * with `page.route(...).fulfill(...)` against a hardcoded fixture identity —
 * not reusable standalone against live prod, where the real backend assigns the
 * file's id/mime/size/url. Adapted here to hit the REAL endpoints and check
 * self-consistency (whatever identity the real upload returns is exactly what
 * gets forwarded), rather than asserting hardcoded mock values. The one
 * exception is the still-uploading case: live prod won't reliably stall an
 * upload on demand, so that ONE endpoint is delayed at the network layer
 * (never touching the real backend, never gated) to make the guard testable.
 *
 * A FAILED upload is deliberately not covered — see the note at the bottom.
 */

const CSV_FILE_NAME = 'e2e-current-attachment-products.csv';
const CSV_BUFFER = Buffer.from(['Name,Price,Quantity', 'Widget,9.99,3', 'Gadget,19.50,1', ''].join('\n'), 'utf-8');

interface UploadedFileRecord {
  id?: string;
  file_id?: string;
  name?: string;
  mime?: string;
  size?: number;
  url?: string;
}

/** The real bulk-upload response is either `{ details: [...] }` or a bare record/array — accept any shape. */
function firstUploadedFile(json: unknown): UploadedFileRecord | null {
  if (!json || typeof json !== 'object') return null;
  const withDetails = json as { details?: unknown };
  if (Array.isArray(withDetails.details) && withDetails.details.length > 0) {
    return withDetails.details[0] as UploadedFileRecord;
  }
  if (Array.isArray(json)) return (json[0] as UploadedFileRecord | undefined) ?? null;
  return json as UploadedFileRecord;
}

interface AskFileRef {
  id?: string;
  file_id?: string;
  name?: string;
}
interface AskBody {
  content?: string;
  files?: AskFileRef[];
}

test.describe('web · маршрутизация текущего CSV-вложения', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('загруженный CSV пересылается в ask с точно той идентичностью, что вернула загрузка', async ({ page }) => {
    requireSpendAllowed(); // triggers a real ask / real inference
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.startNewChat();

    const uploadResponsePromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(res.url()).pathname),
      { timeout: 30_000 },
    );
    await app.chatFileInput().setInputFiles({ name: CSV_FILE_NAME, mimeType: 'text/csv', buffer: CSV_BUFFER });
    const uploadResponse = await uploadResponsePromise;
    expect(uploadResponse.ok(), `upload → ${uploadResponse.status()}`).toBeTruthy();
    const uploaded = firstUploadedFile(await uploadResponse.json().catch(() => null));
    expect(uploaded, 'upload response must describe the uploaded file').toBeTruthy();

    await expect(page.getByText(CSV_FILE_NAME, { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 15_000 });

    // The response can arrive one React tick before the composer commits the
    // returned identity into its outgoing `files` state. The pause stays: the
    // product's canSend is `hasInputText || uploads.some(isValidComposerUpload)`
    // (maracuya_web composerSend.ts / InputBlock.tsx:426), so a typed prompt
    // enables the send button while the file is still uncommitted — waiting on
    // the button INSTEAD of pausing sent `"files":[]` on live prod. The button
    // wait below is an extra guard on top, not a replacement.
    await page.waitForTimeout(750);
    // The composer can DROP an already-uploaded file after the fact: chat-main.tsx
    // clears uploads from an effect keyed on virtualNewChatDraft?.clientId
    // (maracuya_web chat-main.tsx:1336-1341), which lands asynchronously after
    // "Новый чат" — well after waitForChatReady() said the composer was up. Re-check
    // AFTER the settle pause so a wiped attachment fails here, naming the real
    // cause, instead of surfacing later as an opaque `"files":[]` ask body.
    await expect(
      page.getByText(CSV_FILE_NAME, { exact: true }).first(),
      'композер потерял вложение уже после загрузки — файл не доедет до ask',
    ).toBeVisible({ timeout: 10_000 });

    const prompt = 'Add Total = Price multiplied by Quantity and return CSV.';
    const sendButton = page.locator('[data-state="send"]');
    await app.composer().click();
    await app.composer().fill(prompt);
    await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
      timeout: 60_000,
    });

    const askRequestPromise = page.waitForRequest(
      (req) => req.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(req.url()).pathname),
      { timeout: 30_000 },
    );
    await sendButton.click();
    const askRequest = await askRequestPromise;
    const askResponse = await askRequest.response();
    expect(askResponse?.ok(), `ask → ${askResponse?.status()}`).toBeTruthy();

    const body = askRequest.postDataJSON() as AskBody;
    expect(body.content).toBe(prompt);
    expect(body.files).toHaveLength(1);
    const sentFile = body.files?.[0];
    // Self-consistency: whatever identity the real upload assigned must be exactly
    // what the composer forwards — the real backend's field values aren't ours to fix.
    expect(sentFile?.name ?? null).toBe(uploaded?.name ?? null);
    expect(sentFile?.id ?? sentFile?.file_id ?? null).toBe(uploaded?.id ?? uploaded?.file_id ?? null);

    // Let the streamed reply finish before the shared page moves on.
    await expect(page.locator('[data-state="send"]')).toBeVisible({ timeout: 90_000 });
  });

  test('отправка блокируется, пока загрузка CSV выполняется', async ({ page }) => {
    const app = new WebApp(page);
    await app.startNewChat();

    await page.route('**/files/upload/bulk', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await route.continue();
    });
    await app.chatFileInput().setInputFiles({ name: CSV_FILE_NAME, mimeType: 'text/csv', buffer: CSV_BUFFER });
    await app.composer().fill('Process this CSV and return a CSV file.');
    await expect(page.locator('[data-state="send"]')).toBeDisabled({ timeout: 3000 });
  });

  // Убран по решению команды (2026-07-28): требования "не отправлять, пока висит
  // вложение с ошибкой загрузки" нет. Продукт сознательно отправляет текст, даже
  // если файл не доехал, — проверять тут нечего.
});

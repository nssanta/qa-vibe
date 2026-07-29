import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth, requireSpendAllowed } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { apiDelete } from '../../../../src/inPageApi';
import { urls } from '../../../../src/config';

/**
 * Attachment isolation across two independent scenarios that both build on the
 * SAME product mechanic exercised by composer-survives-tab-switch.spec.ts: a
 * brand new chat is "virtual" (unsent) and only becomes a real, persisted
 * conversation once it is dirtied (here: by an attachment) AND "Новый чат" is
 * clicked again (materializeVirtualNewChat, maracuya_web virtualNewChat.ts).
 *
 * This file does NOT exercise that neighbouring spec's tab-switch defect —
 * there is no "Папки" round trip here, and no composer-unmount bug is in
 * scope. The two scenarios below are unrelated to it:
 *
 *   1. Deleting an attachment BEFORE sending removes exactly that file from
 *      the outgoing `ask` request — verified by identity (name + id), not
 *      just by the resulting file count, so a bug that swaps which of two
 *      files survives cannot hide behind a correct-looking `files.length === 1`.
 *
 *   2. An attachment stays scoped to the chat it was added to: attach a file
 *      in chat A, click "Новый чат" (which silently materializes A in the
 *      background because a pending upload makes the virtual draft "dirty" —
 *      isVirtualNewChatDirty, virtualNewChat.ts:30-41), land on an empty
 *      chat B, and confirm the file is visible in A but never in B.
 *
 * Scenario 2 spends NO inference: the chat is materialized purely by having a
 * pending upload (isVirtualNewChatDirty), never by sending a message, so
 * requireSpendAllowed() is not used there.
 *
 * Chat A's row in the sidebar is identified by diffing the row list right
 * before vs. right after the materializing click, NOT by title text: a
 * materialized-but-never-renamed chat always falls back to the literal title
 * "New chat" (ChatItem.tsx), of which several can already exist from earlier
 * runs, and the list itself re-sorts by activity from OTHER workers sharing
 * the same generic test account (see chat-rename.spec.ts's activeChatRow()
 * comment for the same concern). When the diff is not a clean single
 * insertion, the test fails with an explicit message instead of guessing.
 */

// ── Test file fixtures ───────────────────────────────────────────────────────

interface AttachmentFixture {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Real prose, not a one-liner — matches composer-survives-tab-switch.spec.ts's reasoning. */
function textFile(name: string, label: string): AttachmentFixture {
  const lines = Array.from(
    { length: 8 },
    (_, i) => `${label}, строка ${i + 1}: содержимое для проверки изоляции вложений между чатами.`,
  );
  return { name, mimeType: 'text/plain', buffer: Buffer.from(lines.join('\n'), 'utf-8') };
}

const FILE_A = textFile('e2e-attachment-isolation-a.txt', 'Файл A');
const FILE_B = textFile('e2e-attachment-isolation-b.txt', 'Файл B');
const FILE_ISOLATION = textFile('e2e-attachment-isolation-solo.txt', 'Изоляция');

// ── Upload identity (self-consistency, same approach as current-csv-routing.spec.ts) ──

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

// ── Composer helpers ─────────────────────────────────────────────────────────

/**
 * Attach one file through the composer's hidden input and wait for it to
 * settle: the upload response resolves with a real identity, its chip
 * renders, and the in-progress percentage indicator disappears. Returns the
 * identity the real backend assigned (name/id) — self-consistency, not a
 * hardcoded fixture, mirroring current-csv-routing.spec.ts.
 */
async function attachFile(page: Page, app: WebApp, file: AttachmentFixture): Promise<UploadedFileRecord | null> {
  const uploadResponsePromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 30_000 },
  );
  await app.chatFileInput().setInputFiles(file);
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.ok(), `загрузка файла "${file.name}" должна пройти успешно, а вернула ${uploadResponse.status()}`).toBeTruthy();
  const uploaded = firstUploadedFile(await uploadResponse.json().catch(() => null));
  expect(uploaded, `ответ на загрузку файла "${file.name}" должен описывать загруженный файл`).toBeTruthy();
  const uploadedId = uploaded?.id ?? uploaded?.file_id ?? null;
  expect(uploadedId, `у загруженного файла "${file.name}" должен быть идентификатор (id/file_id) в ответе загрузки`).toBeTruthy();

  await expect(
    page.getByText(file.name, { exact: true }).first(),
    `чип файла "${file.name}" должен появиться в композере после загрузки`,
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByText(/^\d+%$/),
    `индикатор процента загрузки не должен оставаться висеть после того, как файл "${file.name}" загрузился`,
  ).toHaveCount(0, { timeout: 15_000 });
  return uploaded;
}

/**
 * Same settle-then-recheck guard as current-csv-routing.spec.ts: the composer
 * can silently drop ALL uploads shortly after "Новый чат" via an effect keyed
 * on virtualNewChatDraft?.clientId (maracuya_web chat-main.tsx:1336-1341),
 * which lands asynchronously — after the chip already rendered and after
 * waitForChatReady() said the composer was up. Both tests below attach right
 * after startNewChat(), the exact precondition for that race, so the guard is
 * copied here deliberately (not by default): re-checking after a short settle
 * turns a silently wiped attachment into a clear failure here, instead of a
 * confusing one several steps later (an empty ask `files`, or a "missing"
 * chip in what looks like the right chat).
 */
async function assertAttachmentsSettled(page: Page, fileNames: readonly string[]): Promise<void> {
  await page.waitForTimeout(750);
  for (const name of fileNames) {
    await expect(
      page.getByText(name, { exact: true }).first(),
      `вложение "${name}" пропало из композера ещё до отправки — гонка с фоновой очисткой драфта нового чата`,
    ).toBeVisible({ timeout: 10_000 });
  }
}

/**
 * The delete (Trash2) button for a given attachment's chip. SelectedAttachments.tsx:136-142
 * gives the button neither an aria-label nor a data-testid, so it is targeted
 * structurally: climb from the file name up to the nearest ancestor (or the
 * name node itself) that also contains a button holding a lucide "trash-2"
 * icon — that ancestor is the chip. The class-name check is a `contains()`
 * rather than an exact match because lucide-react has shipped this icon's
 * class as both `lucide-trash-2` and `lucide-trash-2-icon` across versions.
 */
function attachmentDeleteButton(page: Page, fileName: string): Locator {
  const nameNode = page.getByText(fileName, { exact: true }).first();
  const chip = nameNode.locator('xpath=ancestor-or-self::*[.//button[.//*[contains(@class, "lucide-trash-2")]]][1]');
  return chip.locator('button').filter({ has: page.locator('[class*="lucide-trash-2"]') }).first();
}

// ── Chat-list helpers (not in WebApp yet — same pattern as chat-rename/chat-delete specs) ──

function chatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow');
}

function activeChatRows(page: Page): Locator {
  return page.locator('[data-sidebar-panel="chats"] .mc-srow.is-active');
}

/**
 * Find which index in `after` holds the single row inserted since `before` —
 * i.e. the row materialized by THIS test, rather than a pre-existing/foreign
 * one. Requires `before` to reappear as an exact, order-preserving
 * subsequence of `after` with exactly one extra element, meaning nothing else
 * in the sidebar was reordered or renamed in between. Returns null when that
 * does not hold (e.g. concurrent activity from another worker on the shared
 * test account), so the caller can fail loudly instead of guessing which row
 * is "chat A".
 */
function findInsertedRowIndex(before: readonly string[], after: readonly string[]): number | null {
  if (after.length !== before.length + 1) return null;
  let i = 0;
  let insertedAt = -1;
  for (let j = 0; j < after.length; j += 1) {
    if (i < before.length && after[j] === before[i]) {
      i += 1;
      continue;
    }
    if (insertedAt !== -1) return null; // a second mismatch — not a clean single insertion
    insertedAt = j;
  }
  if (i !== before.length) return null; // did not consume the whole `before` sequence, in order
  return insertedAt === -1 ? after.length - 1 : insertedAt;
}

function waitForConversationCreateResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/conversations\/?$/.test(new URL(res.url()).pathname),
    { timeout: 20_000 },
  );
}

test.describe('web · вложения · удаление и изоляция между чатами', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test('удаление вложения до отправки убирает его из запроса', async ({ page }) => {
    requireSpendAllowed(); // triggers a real ask / real inference
    test.setTimeout(180_000);
    const app = new WebApp(page);
    await app.startNewChat();

    const uploadedA = await attachFile(page, app, FILE_A);
    const uploadedB = await attachFile(page, app, FILE_B);
    await assertAttachmentsSettled(page, [FILE_A.name, FILE_B.name]);

    await attachmentDeleteButton(page, FILE_A.name).click();
    await expect(
      page.getByText(FILE_A.name, { exact: true }),
      'после клика по корзине чип первого файла должен полностью исчезнуть из композера',
    ).toHaveCount(0, { timeout: 10_000 });
    await expect(
      page.getByText(FILE_B.name, { exact: true }).first(),
      'удаление первого файла не должно задевать второй — его чип обязан остаться видимым',
    ).toBeVisible();

    const prompt = 'Ответь одним словом: получил.';
    await app.composer().click();
    await app.composer().fill(prompt);
    const sendButton = page.locator('[data-state="send"]');
    await expect(
      sendButton,
      'после удаления одного из двух файлов кнопка отправки должна оставаться доступной',
    ).toBeEnabled({ timeout: 60_000 });

    const askRequestPromise = page.waitForRequest(
      (req) => req.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(req.url()).pathname),
      { timeout: 30_000 },
    );
    await sendButton.click();
    const askRequest = await askRequestPromise;
    const askResponse = await askRequest.response();
    expect(
      askResponse?.ok(),
      `запрос ask должен завершиться успешно, а сервер ответил статусом ${askResponse?.status()}`,
    ).toBeTruthy();

    const body = askRequest.postDataJSON() as AskBody;
    expect(
      body.files,
      'в теле ask должен остаться ровно один файл — удалённый до отправки не должен доехать до сервера',
    ).toHaveLength(1);
    const sentFile = body.files?.[0];
    // Identity, not just count: the survivor sent to the server must be file B, never the deleted file A.
    expect(
      sentFile?.name ?? null,
      'в ask должен уйти именно оставшийся файл B, а не какой-то другой — имена должны совпасть',
    ).toBe(uploadedB?.name ?? null);
    expect(
      sentFile?.id ?? sentFile?.file_id ?? null,
      'идентификатор файла в ask должен совпадать с идентификатором, который загрузка присвоила файлу B',
    ).toBe(uploadedB?.id ?? uploadedB?.file_id ?? null);
    expect(
      sentFile?.id ?? sentFile?.file_id ?? null,
      'удалённый до отправки файл A не должен оказаться тем файлом, что доехал до ask',
    ).not.toBe(uploadedA?.id ?? uploadedA?.file_id ?? null);

    // Let the streamed reply finish before the shared page moves on to the next test.
    await expect(
      page.locator('[data-state="send"]'),
      'генерация ответа должна завершиться до конца теста, иначе незавершённый стрим достанется следующему тесту',
    ).toBeVisible({ timeout: 90_000 });
  });

  // No requireSpendAllowed(): nothing is ever sent — chat A is materialized purely
  // by carrying a pending upload (isVirtualNewChatDirty), never by a message, so
  // this scenario costs no inference.
  test('вложение остаётся в своём чате и не появляется в другом', async ({ page }) => {
    test.setTimeout(180_000);
    const app = new WebApp(page);
    let chatAId: string | null = null;

    try {
      // ── Chat A (virtual): attach the file ──
      await app.startNewChat();
      await attachFile(page, app, FILE_ISOLATION);
      await assertAttachmentsSettled(page, [FILE_ISOLATION.name]);

      // Snapshot the sidebar BEFORE materializing A, so the newly appeared row
      // can be identified precisely rather than guessed by title/position —
      // both ambiguous here (see findInsertedRowIndex's docstring).
      const beforeTitles = (await chatRows(page).allTextContents()).map((t) => t.trim());

      const createResponsePromise = waitForConversationCreateResponse(page);
      await app.startNewChat(); // "Новый чат": A materializes in the background, we land on virtual chat B
      const createResponse = await createResponsePromise;
      expect(
        createResponse.ok(),
        `материализация чата А (POST /conversations) должна пройти успешно, а сервер ответил ${createResponse.status()}`,
      ).toBeTruthy();
      const createdJson = (await createResponse.json().catch(() => null)) as { conversation_id?: string } | null;
      chatAId = createdJson?.conversation_id ?? null;
      expect(chatAId, 'ответ на материализацию чата А должен содержать его conversation_id').toBeTruthy();

      // ── Chat B (virtual, empty): confirm we really left A, and the file is NOT here ──
      await expect(
        activeChatRows(page),
        'сразу после "Новый чат" ни одна строка сайдбара не должна быть активной — мы должны быть в новом пустом чате Б, а не всё ещё в А',
      ).toHaveCount(0, { timeout: 10_000 });
      await expect(
        page.getByText(FILE_ISOLATION.name, { exact: true }),
        'в новом чате Б не должно быть вложения, приложенного в чате А',
      ).toHaveCount(0, { timeout: 10_000 });

      // ── Locate chat A's newly appeared row deterministically ──
      await expect(
        chatRows(page),
        'после материализации чата А в сайдбаре должна появиться ровно одна новая строка',
      ).toHaveCount(beforeTitles.length + 1, { timeout: 20_000 });
      const afterTitles = (await chatRows(page).allTextContents()).map((t) => t.trim());
      const insertedIndex = findInsertedRowIndex(beforeTitles, afterTitles);
      if (insertedIndex === null) {
        throw new Error(
          '[CHAT_A_AMBIGUOUS] не удалось однозначно определить, какая строка сайдбара — это материализованный ' +
            'чат А (список мог переупорядочиться из-за параллельной активности на общем тестовом аккаунте). ' +
            `до: ${JSON.stringify(beforeTitles)}; после: ${JSON.stringify(afterTitles)}`,
        );
      }

      // ── Open chat A and confirm the attachment is back ──
      await chatRows(page).nth(insertedIndex).click();
      await expect(
        page.getByText(FILE_ISOLATION.name, { exact: true }).first(),
        'в открытом чате А вложение должно быть снова видно в композере',
      ).toBeVisible({ timeout: 15_000 });

      // ── Back to a fresh "B": confirm we left A again, and the file still does not leak ──
      await app.startNewChat();
      await expect(
        activeChatRows(page),
        'после возврата в новый чат ни одна строка сайдбара не должна быть активной — иначе мы всё ещё в А, а не в Б',
      ).toHaveCount(0, { timeout: 10_000 });
      await expect(
        page.getByText(FILE_ISOLATION.name, { exact: true }),
        'после возврата в Б вложение из чата А снова не должно быть видно',
      ).toHaveCount(0, { timeout: 10_000 });
    } finally {
      // Best-effort API cleanup so materialized chat A does not pile up on live prod.
      if (chatAId) {
        await apiDelete(page, `${urls.api}/conversations/${chatAId}`).catch(() => {});
      }
    }
  });
});

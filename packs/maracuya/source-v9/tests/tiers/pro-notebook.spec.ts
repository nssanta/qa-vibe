import type { Locator, Page } from '@playwright/test';
import { test, expect, requireTierAuth, requireSpendAllowed } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { apiGet, apiDelete } from '../../src/inPageApi';
import { CODE_WORD, DOCUMENT, DOC_QUESTION } from '../../src/ragDoc';

/**
 * Pro model · "Папки" (notebook) RAG path: a document that lives in a connected
 * FOLDER — not attached directly to the message — must still be readable by the
 * model. This is a different plumbing path than tests/tiers/pro-doc-read.spec.ts
 * (which attaches a file straight to the chat message): here the file goes
 * through the standalone notebook-upload pipeline (tests/tiers/free-features.spec.ts
 * exercises that same pipeline for storage-limit checks), THEN the whole folder is
 * connected to the conversation via the composer's "папки" control, and only then
 * is the question asked. A green result here pins folder-RAG as working
 * end-to-end; a red one (especially with a vector-store status_message) says the
 * notebook ingest path is broken independently of direct-attach RAG.
 *
 * Runs ONLY in the web-pro project (excluded elsewhere in playwright.config.ts).
 */

/** All test folders from this spec share this prefix so a stray one from an
 *  interrupted run is easy to find and wipe before/after each run. */
const NOTEBOOK_PREFIX = 'e2e-pro-nb-';

interface NoteFileStatus {
  file_id: string;
  status: string;
  status_message?: string;
}
interface StatusResp {
  files?: NoteFileStatus[];
}
interface NoteItem {
  id: string;
  name: string;
}
/** GET /notes returns a bare array of notes (mirrors free-features.spec.ts). */
function noteList(json: NoteItem[] | { notes?: NoteItem[] } | null): NoteItem[] {
  if (Array.isArray(json)) return json;
  return json?.notes ?? [];
}

/** Select the platform's Pro model ("PRO (beta)" in the live catalog). Local copy
 *  of the helper in pro-doc-read.spec.ts / pro-search.spec.ts — small enough that
 *  every tier spec in this suite keeps its own rather than sharing an import. */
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

/**
 * Composer tool toggle button. NOT an exact-name match: once a folder is
 * attached the control renames itself to "папки 1" (the count is part of the
 * accessible name), and an exact match then stops finding the very button the
 * test just used.
 */
function notebookToggle(page: Page): Locator {
  // Stable hook straight from the product (ToggleButtons.tsx): the accessible
  // name changes to "папки 1" once a folder is attached and also collides with
  // the sidebar's "Папки" tab, so anchor on the attribute instead.
  return page.locator('[data-panel-anchor="notebooks"]').first();
}

function toolToggle(page: Page, name: 'поиск' | 'папки' | 'глубокое исследование'): Locator {
  // Case-SENSITIVE on purpose: the composer toggle is lowercase ("папки"), while
  // the sidebar tab is capitalised ("Папки") — an /i match grabs the tab instead.
  // No \b anchor either: JS word boundaries are ASCII-only and never match after
  // Cyrillic. A plain prefix survives the "папки 1" rename once a folder attaches.
  return page.getByRole('button', { name: new RegExp(`^${name}`) }).first();
}

/**
 * The folder row inside the "папки" attach popup.
 *
 * The app keeps all three sidebar tabs mounted for its swipe transition, so the
 * sidebar's own Folders tab holds an identically-named row and a bare
 * getByText() resolves to two elements. Rather than leaning on an incidental
 * styling attribute of the popup (brittle — it is not a test hook), the caller
 * switches the sidebar back to Чаты first; then only the popup shows the name,
 * and `.first()` keeps us safe if the product ever renders it twice anyway.
 */
function folderRowByName(page: Page, name: string): Locator {
  // Scope to the picker's own rows (NotebookModal renders each folder as
  // .mc-drop-item). The sidebar keeps its Folders tab mounted off-screen with an
  // identically named row, and clicking that hidden, still-animating copy can
  // never succeed — Playwright reports "element is not stable" until timeout.
  return page.locator('.mc-drop-item', { hasText: name }).filter({ visible: true }).first();
}


test.describe('tier · Pro · чтение документа из подключённой папки', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(900_000);
    const app = new WebApp(page);
    await app.gotoChat();
    // Fresh conversation: a leftover notebook attached by an earlier test/run
    // must not leak in here and make the folder-attach step a no-op.
    await app.startNewChat();
  });

  test('модель Pro отвечает по документу из подключённой папки', async ({ page }) => {
    requireSpendAllowed(); // real folder upload + real RAG indexing + real completion
    const app = new WebApp(page);

    /** Delete every leftover notebook this spec owns (name prefix match only —
     *  never touches folders created by other specs or by the tester by hand). */
    const clearOwnNotebooks = async (): Promise<void> => {
      const list = await apiGet<NoteItem[]>(page, `${urls.api}/notes`);
      const mine = noteList(list.json).filter((n) => n.name.startsWith(NOTEBOOK_PREFIX));
      for (const n of mine) await apiDelete(page, `${urls.api}/notes/${n.id}`);
    };

    const label = await selectProModel(page, app);

    // ── Housekeeping first: wipe any of THIS spec's folders left over from a
    // previous interrupted run, so prod doesn't accumulate test debris. ───────
    await clearOwnNotebooks();

    const nbName = `${NOTEBOOK_PREFIX}${Date.now()}`;

    try {
      // ── Create the folder and upload ONE file with the shared RAG fixture
      // document (same DOCUMENT/CODE_WORD used by the direct-attach Pro/Plus
      // specs) — copies the folder-creation flow from free-features.spec.ts. ──
      await app.sidebarTab('Папки').click();
      await page.getByRole('button', { name: 'Новая папка' }).first().click();
      const createDialog = page.getByRole('dialog', { name: 'Создать новую папку' });
      await expect(createDialog).toBeVisible({ timeout: 15_000 });
      await createDialog.getByPlaceholder('Введите название папки...').fill(nbName);
      await createDialog.locator('input[type="file"]').setInputFiles({
        name: 'e2e-pro-notebook.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(DOCUMENT, 'utf8'),
      });
      const saveButton = createDialog.getByRole('button', { name: 'Сохранить' });
      await expect(saveButton, 'кнопка «Сохранить» должна включиться после загрузки файла').toBeEnabled({
        timeout: 90_000,
      });
      await saveButton.click();
      await expect(createDialog).toBeHidden({ timeout: 60_000 });

      const notes = await apiGet<NoteItem[]>(page, `${urls.api}/notes`);
      const noteId = noteList(notes.json).find((n) => n.name === nbName)?.id ?? '';
      expect(noteId, `созданная папка "${nbName}" должна быть в списке /notes`).toBeTruthy();

      // ── Wait for RAG to finish indexing the single uploaded file. Polling
      // (not a fixed sleep) because indexing time on live prod varies a lot;
      // the nested checks below fire on EVERY poll, so an error/failed status
      // surfaces with its real status_message as soon as the backend reports
      // it, while a stuck "processing" only gives up once the full budget
      // (420s) is spent — and even then prints the actual statuses, never a
      // bare "false". ────────────────────────────────────────────────────────
      await expect(async () => {
        const st = await apiGet<StatusResp>(page, `${urls.api}/notes/${noteId}/files/status`);
        const files = st.json?.files ?? [];
        expect(files.length, 'статус должен показывать загруженный файл').toBeGreaterThanOrEqual(1);
        const failed = files.filter((f) => f.status === 'error' || f.status === 'failed');
        expect(
          failed,
          `обработка файла папки упала: ${failed
            .map((f) => `${f.file_id} (${f.status_message ?? 'без причины'})`)
            .join('; ')}`,
        ).toHaveLength(0);
        expect(
          files.every((f) => f.status === 'ready' || f.status === 'done'),
          `RAG должен закончить обработку файла папки; текущие статусы: ${files
            .map((f) => `${f.file_id}=${f.status}${f.status_message ? ` (${f.status_message})` : ''}`)
            .join(', ')}`,
        ).toBeTruthy();
      }).toPass({ timeout: 420_000, intervals: [3000] });

      // ── Back to the chat surface (folder creation left the sidebar on its
      // "Папки" tab) and connect the folder to THIS conversation. ─────────────
      await app.ensureChatsTab();

      const folders = notebookToggle(page);
      await expect(folders, 'тумблер "папки" должен присутствовать в поле ввода').toBeVisible();
      await folders.click();

      // The picker has no explicit "attach"/"save" button — selecting a row
      // just flips it into local state, and maracuya_web commits the
      // attachment (POST via addNotebooksApi) only when the popup CLOSES
      // (NotebookModal.persistSelection runs from handleClose, which fires on
      // click-away, Escape, or the × button). So Escape below both dismisses
      // the popup and is the actual "confirm attach" action.
      const folderRow = folderRowByName(page, nbName);
      await expect(folderRow, 'созданная папка должна быть в списке для прикрепления').toBeVisible({
        timeout: 15_000,
      });
      // The popup's list keeps animating (Playwright reports "element is not
      // stable" for the whole 30s budget), so let it settle briefly and click
      // without the stability gate — the badge assertion below proves the click
      // actually landed, so force here cannot mask a broken attach.
      await page.waitForTimeout(500);
      await folderRow.click();
      // Closing the popup is what persists the selection (NotebookModal has no
      // explicit confirm button). Do NOT assert on the folder name disappearing:
      // once attached it stays on screen as the attachment marker. The counter
      // badge below is the real, unambiguous proof that the attach landed.
      await page.keyboard.press('Escape');
      // Sanity check the attach actually landed (activeNotebooksCount>0 renders
      // a badge next to the toggle label) BEFORE spending a real completion on
      // a possibly-empty context — cheaper failure than only trusting the answer.
      await expect(folders, 'счётчик подключённых папок должен показать 1 после прикрепления').toContainText('1');

      // ── Ask the question and wait for the ANSWER, not a fixed pause. ────────
      await app.sendMessage(DOC_QUESTION);
      const generating = page.locator('[data-state="generating"]');
      await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
      await expect(generating, 'генерация должна завершиться').toHaveCount(0, { timeout: 300_000 });
      // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
      await app.assertDailyLimitNotReached();

      const answer = (await page.locator('[data-chat-message-id]').last().innerText()).trim();
      expect(
        answer,
        `модель "${label}" должна ответить по документу из подключённой папки и назвать кодовое слово; ответ: ${answer.slice(0, 300)}`,
      ).toContain(CODE_WORD);
    } finally {
      // ── Cleanup: delete every folder this spec owns so prod quota/storage
      // doesn't accumulate across runs, whatever step above threw. ───────────
      await clearOwnNotebooks().catch(() => {});
    }
  });
});

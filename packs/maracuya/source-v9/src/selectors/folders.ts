import { type Page, type Locator, expect } from '@playwright/test';
import { urls } from '../config';
import { apiGet, apiDelete } from '../inPageApi';

/**
 * Page object for the "Папки" (folders / notebooks) surface.
 *
 * Folder mechanics used to live copy-pasted inside tests/tiers/pro-notebook.spec.ts
 * and tests/tiers/free-features.spec.ts, which only exercise folders as a means to an
 * end (RAG retrieval and the storage quota). The folder CRUD specs need the same
 * steps plus the row menu, so the whole flow moved here once.
 *
 * Scoping note that matters for every locator below: the sidebar keeps ALL THREE
 * tabs (Чаты / Агенты / Папки) mounted at once for its swipe transition, and a
 * folder row shares the `.mc-srow` class with chat and agent rows (NotebookItem.tsx,
 * ChatItem.tsx, BotItem.tsx). The folders panel has no `data-sidebar-panel` hook of
 * its own (NotesTab.tsx renders a bare `.chat-list`), so rows are matched by
 * `.mc-srow` + visible + the folder's unique name. Always create folders through
 * `uniqueFolderName()` so that name cannot collide with a chat the tester has open.
 */

/** Every folder this suite creates starts with this, so cleanup can find its own. */
export const FOLDER_PREFIX = 'e2e-fld-';

/** A folder name no other test (or a human's real folder) can collide with. */
export function uniqueFolderName(tag: string): string {
  return `${FOLDER_PREFIX}${tag}-${Date.now()}`;
}

export interface NoteItem {
  id: string;
  name: string;
  is_pinned?: boolean;
}

/** `GET /notes` returns a bare array in some builds and `{notes: []}` in others. */
function noteList(json: NoteItem[] | { notes?: NoteItem[] } | null): NoteItem[] {
  if (Array.isArray(json)) return json;
  return json?.notes ?? [];
}

/** Read the account's folders through the browser's authenticated session. */
export async function listNotes(page: Page): Promise<NoteItem[]> {
  const res = await apiGet<NoteItem[]>(page, `${urls.api}/notes`);
  return noteList(res.json);
}

/**
 * Delete exactly the named folders. THIS is the cleanup a test should run.
 *
 * Deliberately not prefix-matched: `playwright.config.ts` sets `fullyParallel` with
 * up to 4 workers, and every web-auth test signs into the SAME account, so a
 * prefix-wide sweep in one test's afterEach can delete a folder another test is
 * still using. Naming the folders it created keeps a test's cleanup to its own
 * debris no matter how the runner schedules things.
 *
 * Best-effort: a failing delete must not abort a loop that still has other debris
 * to remove, and cleanup must never be the thing that fails a test.
 * @returns how many folders were actually deleted
 */
export async function deleteFoldersByNames(page: Page, names: string[]): Promise<number> {
  if (!names.length) return 0;
  const wanted = new Set(names);
  let deleted = 0;
  for (const note of (await listNotes(page).catch(() => [])).filter((n) => wanted.has(n.name))) {
    const res = await apiDelete(page, `${urls.api}/notes/${note.id}`).catch(() => null);
    if (res?.ok) deleted += 1;
  }
  return deleted;
}

/**
 * Sweep folders left behind by an INTERRUPTED earlier run (Ctrl-C, crash), so prod
 * does not slowly fill with test debris.
 *
 * Age-gated, and that is what makes it safe next to `deleteFoldersByNames`: every
 * name from `uniqueFolderName()` ends in a `Date.now()` stamp, so a folder younger
 * than `maxAgeMs` is presumed to belong to a test running RIGHT NOW (possibly in
 * another worker) and is left alone. Folders whose name does not parse are also
 * left alone rather than guessed about.
 * @returns how many stale folders were deleted
 */
export async function deleteStaleFolders(page: Page, maxAgeMs = 30 * 60 * 1000): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  let deleted = 0;
  for (const note of (await listNotes(page).catch(() => [])).filter((n) => n.name.startsWith(FOLDER_PREFIX))) {
    const stamp = Number(note.name.split('-').pop());
    if (!Number.isFinite(stamp) || stamp >= cutoff) continue;
    const res = await apiDelete(page, `${urls.api}/notes/${note.id}`).catch(() => null);
    if (res?.ok) deleted += 1;
  }
  return deleted;
}

export class FoldersPanel {
  constructor(private readonly page: Page) {}

  // ── Sidebar panel ─────────────────────────────────────────────────────────
  /** Switch to the "Папки" tab and wait until it is really on screen. */
  async open(): Promise<void> {
    await this.page.getByRole('button', { name: 'Папки', exact: true }).first().click();
    // Confirm the switch with a control that exists ONLY on this tab. Asserting on
    // something present on every tab cannot tell "switched" from "the click did
    // nothing" — exactly the false-green that hid a real defect in test #60.
    await expect(
      this.newFolderButton(),
      'клик по вкладке "Папки" должен открыть панель папок',
    ).toBeVisible({ timeout: 20_000 });
  }

  newFolderButton(): Locator {
    return this.page.getByRole('button', { name: 'Новая папка' }).first();
  }

  /**
   * A folder row in the sidebar list. Visible-filtered and name-matched — see the
   * scoping note at the top of this file.
   */
  row(name: string): Locator {
    return this.page.locator('.mc-srow').filter({ hasText: name }).filter({ visible: true }).first();
  }

  /** Names of the folder rows currently rendered, top to bottom. */
  async visibleRowNames(): Promise<string[]> {
    const titles = this.page.locator('.mc-srow:visible .mc-srow-title');
    return (await titles.allInnerTexts()).map((t) => t.trim());
  }

  /** The pin marker rendered inside a pinned folder's row (NotebookItem.tsx). */
  pinnedMarker(name: string): Locator {
    return this.row(name).locator('svg.lucide-pin, svg.lucide-pin-icon');
  }

  // ── Row menu ──────────────────────────────────────────────────────────────
  /**
   * Open a folder row's "…" menu. `aria-label="Menu"` is hardcoded English in the
   * product (NotebookItem.tsx:223), so it does not move with the UI language.
   */
  async openRowMenu(name: string): Promise<void> {
    const row = this.row(name);
    await expect(row, `папка "${name}" должна быть в списке`).toBeVisible({ timeout: 20_000 });
    // The dots button is revealed on hover on desktop; hovering first makes the
    // click land on a settled element instead of one mid-transition.
    await row.hover();
    await row.getByRole('button', { name: 'Menu' }).click();
    await expect(
      this.menuItem('Переименовать'),
      `меню папки "${name}" должно открыться`,
    ).toBeVisible({ timeout: 10_000 });
  }

  /** An item of the currently open row menu (NotebookMenu.tsx renders `.mc-menu-item`). */
  menuItem(text: string | RegExp): Locator {
    return this.page.locator('.mc-menu-item').filter({ hasText: text }).filter({ visible: true }).first();
  }

  // ── Create / edit dialog ──────────────────────────────────────────────────
  /**
   * The create/edit dialog. Its `aria-label` is STATIC in the product — always
   * "Создать новую папку", even when editing an existing folder
   * (NotebookEditModal.tsx:1118; the `notebook.editTitle` string is unused). So the
   * same locator serves both create and rename.
   */
  dialog(): Locator {
    return this.page.getByRole('dialog', { name: 'Создать новую папку' });
  }

  nameInput(): Locator {
    return this.dialog().getByPlaceholder('Введите название папки...');
  }

  saveButton(): Locator {
    return this.dialog().getByRole('button', { name: 'Сохранить' });
  }

  /** Validation message shown under the name field when it is left empty. */
  nameRequiredError(): Locator {
    return this.page.getByText('Название папки обязательно', { exact: false });
  }

  /** Open the create dialog from the sidebar and wait for it. */
  async openCreateDialog(): Promise<void> {
    await this.newFolderButton().click();
    await expect(this.dialog(), 'диалог создания папки должен открыться').toBeVisible({ timeout: 15_000 });
  }

  /**
   * Create a folder end-to-end: dialog → name → optional files → Save.
   *
   * Waits for Save to become ENABLED rather than pausing: with files attached the
   * product keeps it disabled until every upload finishes, so this is the product's
   * own "ready" signal. Uploads on live prod can be slow, hence the wide budget.
   */
  async createFolder(name: string, files: { name: string; mimeType: string; buffer: Buffer }[] = []): Promise<void> {
    await this.openCreateDialog();
    await this.nameInput().fill(name);
    if (files.length) {
      await this.dialog().locator('input[type="file"]').setInputFiles(files);
    }
    await expect(
      this.saveButton(),
      'кнопка «Сохранить» должна включиться (загрузка файлов завершена)',
    ).toBeEnabled({ timeout: 120_000 });
    await this.saveButton().click();
    await expect(this.dialog(), 'диалог должен закрыться после сохранения').toBeHidden({ timeout: 60_000 });
  }

  // ── Composer side: attaching a folder to the current chat ─────────────────
  /**
   * The composer's folders toggle. Anchored on the data attribute, not the name:
   * the accessible name becomes "папки 1" once a folder is attached, and the
   * lowercase "папки" would otherwise also collide with the capitalised sidebar tab.
   */
  composerToggle(): Locator {
    return this.page.locator('[data-panel-anchor="notebooks"]').first();
  }

  /**
   * A folder row inside the attach picker (NotebookModal renders `.mc-drop-item`).
   * Visible-filtered: the sidebar keeps an identically named row mounted off-screen,
   * and clicking that still-animating copy never succeeds.
   */
  pickerRow(name: string): Locator {
    return this.page.locator('.mc-drop-item', { hasText: name }).filter({ visible: true }).first();
  }

  /**
   * Attach a folder to the open conversation and verify the attach landed.
   *
   * The picker has no confirm button: selecting a row only flips local state, and
   * the product persists the attachment when the popup CLOSES
   * (NotebookModal.persistSelection runs from handleClose). So Escape here IS the
   * confirm action, and the counter badge is the only unambiguous proof it worked.
   */
  async attachToChat(name: string): Promise<void> {
    const toggle = this.composerToggle();
    await expect(toggle, 'тумблер "папки" должен быть в поле ввода').toBeVisible({ timeout: 20_000 });
    await toggle.click();
    const row = this.pickerRow(name);
    await expect(row, `папка "${name}" должна быть в списке для прикрепления`).toBeVisible({ timeout: 20_000 });
    // The picker list keeps animating (Playwright reports "element is not stable"
    // for the whole budget), so let it settle briefly. The badge assertion below
    // proves the click landed, so this cannot mask a broken attach.
    await this.page.waitForTimeout(500);
    await row.click();
    await this.page.keyboard.press('Escape');
    await expect(
      toggle,
      'счётчик подключённых папок должен показать 1 после прикрепления',
    ).toContainText('1', { timeout: 20_000 });
  }
}

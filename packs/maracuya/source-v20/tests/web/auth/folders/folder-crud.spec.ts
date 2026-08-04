import type { Locator, Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import {
  FoldersPanel,
  uniqueFolderName,
  listNotes,
  deleteFoldersByNames,
  deleteStaleFolders,
} from '../../../../src/selectors/folders';

/**
 * "Папки" (folders / notebooks) sidebar CRUD.
 *
 * Exercises the plain folder lifecycle end-to-end through the new FoldersPanel
 * page object (src/selectors/folders.ts): create, the required-name validation
 * guard, rename (checked across a reload so it is proven server-persisted, not
 * just local React state), delete via the row menu, and listing several
 * folders at once. No file upload / RAG / chat-attach path here — that is
 * covered by tests/tiers/pro-notebook.spec.ts; this file is the plain CRUD
 * surface the folder mechanics used to be copy-pasted for.
 *
 * Every test creates its OWN uniquely-named folder(s) via uniqueFolderName()
 * so the five scenarios never collide with each other or with a human
 * tester's real folders on the shared account. See the afterEach below for a
 * caveat this does NOT fully cover. Gotchas carried over from the sibling
 * chat-list specs (chat-rename.spec.ts / chat-delete.spec.ts):
 *  - never assert on a click happening, only on its observable result — a
 *    tab-switch check that also passes on the wrong tab is how a real bug hid
 *    behind a green test before (see FoldersPanel.open()'s own comment);
 *  - reload with WebApp.robustReload() (live prod occasionally serves a blank
 *    SPA shell on reload), then re-open the «Папки» tab afterwards — a bare
 *    reload does not keep it selected since the active sidebar tab is
 *    client-side-only state, not part of the URL.
 */

// The delete-confirmation modal is a generic "irreversible action" dialog shared
// across chats/agents/folders (same «Удалить X «ИМЯ» навсегда?» + Отмена/Удалить
// shape as chat-delete.spec.ts) — not part of FoldersPanel, so declared locally,
// the way the chat-list specs do for bits with no page object yet.
//
// Scoped to the modal's own overlay rather than taken as the LAST «Удалить» on the
// page: NotebookMenu renders DeleteModal as a SIBLING of the still-open row menu
// (NotebookMenu.tsx:103-119 — opening the modal does not close the menu), so two
// buttons named «Удалить» coexist. Ordering happens to favour the modal today;
// anchoring on `.modal-overlay-safe` states which one we mean instead of relying
// on that.
function deleteFolderConfirmButton(page: Page): Locator {
  return page.locator('.modal-overlay-safe').getByRole('button', { name: 'Удалить', exact: true }).last();
}

test.describe('web · папки · CRUD', () => {
  // Folders THIS test created, so cleanup below removes only its own debris.
  let created: string[] = [];

  /** Create a folder and register it for cleanup in one step. */
  async function createTracked(folders: FoldersPanel, name: string): Promise<void> {
    created.push(name);
    await folders.createFolder(name);
  }

  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    created = [];
    const app = new WebApp(page);
    await app.gotoChat();
  });

  // Cleanup is BY NAME, not by prefix. `playwright.config.ts` runs fullyParallel
  // with up to 4 workers and every web-auth test signs into the SAME account, so a
  // prefix-wide sweep here could delete a folder another test is still working
  // with (e.g. wipe the rename test's folder mid-flight). deleteStaleFolders then
  // clears only debris older than 30 minutes — that can only be from an
  // interrupted earlier run, never from a test running right now.
  test.afterEach(async ({ page }) => {
    await deleteFoldersByNames(page, created).catch(() => {});
    await deleteStaleFolders(page).catch(() => {});
  });

  test('создание папки: появляется в списке и в /notes', async ({ page }) => {
    const folders = new FoldersPanel(page);
    const name = uniqueFolderName('create');

    await folders.open();
    await createTracked(folders, name);

    await expect(folders.row(name), `папка "${name}" должна появиться в сайдбаре после создания`).toBeVisible({
      timeout: 20_000,
    });

    const notes = await listNotes(page);
    expect(
      notes.some((n) => n.name === name),
      `созданная папка "${name}" должна быть в /notes`,
    ).toBe(true);
  });

  test('сохранение без названия показывает ошибку и не создаёт папку', async ({ page }) => {
    const folders = new FoldersPanel(page);

    await folders.open();

    await folders.openCreateDialog();
    await folders.saveButton().click();

    await expect(
      folders.nameRequiredError(),
      'при пустом имени должна появиться ошибка "Название папки обязательно"',
    ).toBeVisible({ timeout: 10_000 });
    await expect(folders.dialog(), 'диалог создания не должен закрываться при ошибке валидации пустого имени').toBeVisible();

    // Checked by CONTENT, not by a before/after count: the account is shared and
    // the runner is parallel, so another test creating a folder in between would
    // break a count comparison while proving nothing about this dialog. A folder
    // that slipped past the guard would be nameless, and no legitimate folder is.
    const notes = await listNotes(page);
    const nameless = notes.filter((n) => !n.name.trim());
    expect(
      nameless,
      `папка без названия не должна создаваться; найдено безымянных: ${nameless.length}`,
    ).toHaveLength(0);

    await page.keyboard.press('Escape');
    await expect(folders.dialog(), 'диалог должен закрыться по Escape').toBeHidden({ timeout: 10_000 });
  });

  test('переименование сохраняется и переживает перезагрузку', async ({ page }) => {
    const app = new WebApp(page);
    const folders = new FoldersPanel(page);
    const oldName = uniqueFolderName('rename-old');
    const newName = uniqueFolderName('rename-new');

    await folders.open();
    await createTracked(folders, oldName);
    // Registered up front: after a successful rename the folder answers to newName,
    // and cleanup matches by name — tracking only oldName would leak it on prod.
    created.push(newName);
    await expect(folders.row(oldName), `папка "${oldName}" должна существовать перед переименованием`).toBeVisible({
      timeout: 20_000,
    });

    await folders.openRowMenu(oldName);
    await folders.menuItem('Переименовать').click();
    await expect(folders.dialog(), 'диалог редактирования папки должен открыться').toBeVisible({ timeout: 15_000 });
    // The name field is populated straight from the row's already-known data (no
    // separate async fetch, unlike the agent edit dialog's system prompt) — still
    // worth confirming it landed before overwriting, rather than assuming.
    await expect(
      folders.nameInput(),
      `поле имени должно быть предзаполнено текущим именем "${oldName}"`,
    ).toHaveValue(oldName, { timeout: 10_000 });

    await folders.nameInput().fill('');
    await folders.nameInput().fill(newName);
    await folders.saveButton().click();

    await expect(
      page.getByText('Папка отредактирована', { exact: true }),
      'должен появиться тост об успешном переименовании',
    ).toBeVisible({ timeout: 15_000 });
    await expect(folders.dialog(), 'диалог редактирования должен закрыться после сохранения').toBeHidden({
      timeout: 15_000,
    });

    await expect(
      folders.row(oldName),
      `старое имя "${oldName}" не должно остаться в списке после переименования`,
    ).toHaveCount(0, { timeout: 15_000 });
    await expect(
      folders.row(newName),
      `новое имя "${newName}" должно появиться в списке после переименования`,
    ).toBeVisible({ timeout: 15_000 });

    // 'commit' (inside robustReload) avoids stalling on the SPA bundle; its own
    // retry loop rides out an occasional blank-shell reload. The active sidebar
    // tab is client-side-only state, not part of the URL the reload restores —
    // re-open «Папки» explicitly afterwards instead of assuming it stuck.
    await app.robustReload(app.composer());
    await folders.open();
    await expect(
      folders.row(newName),
      `папка "${newName}" должна остаться в списке после перезагрузки страницы`,
    ).toBeVisible({ timeout: 20_000 });
  });

  test('удаление через меню убирает папку из списка и из /notes', async ({ page }) => {
    const folders = new FoldersPanel(page);
    const name = uniqueFolderName('delete');

    await folders.open();
    await createTracked(folders, name);
    await expect(folders.row(name), `папка "${name}" должна существовать перед удалением`).toBeVisible({
      timeout: 20_000,
    });

    await folders.openRowMenu(name);
    await folders.menuItem('Удалить').click();

    // DeleteModal: irreversible-action confirmation (same «X «ИМЯ» навсегда?»
    // shape as chat deletion).
    await expect(
      page.getByText(`Удалить папку «${name}» навсегда?`, { exact: true }),
      'должно появиться подтверждение удаления с именем папки',
    ).toBeVisible({ timeout: 10_000 });
    await deleteFolderConfirmButton(page).click();

    await expect(folders.row(name), `папка "${name}" должна исчезнуть из списка после удаления`).toHaveCount(0, {
      timeout: 15_000,
    });

    const notes = await listNotes(page);
    expect(
      notes.some((n) => n.name === name),
      `удалённая папка "${name}" не должна оставаться в /notes`,
    ).toBe(false);
  });

  test('список папок показывает все созданные папки', async ({ page }) => {
    const folders = new FoldersPanel(page);
    const nameA = uniqueFolderName('list-a');
    const nameB = uniqueFolderName('list-b');

    await folders.open();
    await createTracked(folders, nameA);
    await createTracked(folders, nameB);

    const rowNames = await folders.visibleRowNames();
    expect(
      rowNames,
      `папка "${nameA}" должна быть видна в списке; видно: ${rowNames.join(', ')}`,
    ).toContain(nameA);
    expect(
      rowNames,
      `папка "${nameB}" должна быть видна в списке; видно: ${rowNames.join(', ')}`,
    ).toContain(nameB);

    const notes = await listNotes(page);
    const noteNames = notes.map((n) => n.name);
    expect(noteNames, `папка "${nameA}" должна быть в /notes`).toContain(nameA);
    expect(noteNames, `папка "${nameB}" должна быть в /notes`).toContain(nameB);
  });
});

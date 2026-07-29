import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiDelete } from '../../../../src/inPageApi';
import {
  FoldersPanel,
  uniqueFolderName,
  listNotes,
  deleteFoldersByNames,
  deleteStaleFolders,
  FOLDER_PREFIX,
} from '../../../../src/selectors/folders';

/**
 * "Папки" (folders / notebooks) — pinning and chat-attach persistence.
 *
 * Two scenarios that folder-crud.spec.ts (plain CRUD: create / rename / delete /
 * list) does not cover:
 *  1. Pin/unpin from the row menu reorders the sidebar list and flips
 *     `is_pinned` on the backend (`/notes`) — mirrors chat-pin.spec.ts, but for
 *     folders instead of chats.
 *  2. A folder attached to a brand-new ("virtual", unsent) chat must survive a
 *     page reload without ever sending a message (no inference spend). Getting
 *     this right depends on WHEN maracuya_web fires `POST /notebooks/:id`
 *     relative to materializing the virtual draft into a real conversation —
 *     see the comment above `currentConversationId()` and the one on the final
 *     assertion of the second test for what that means for a FILE-LESS folder
 *     specifically.
 *
 * Both tests use src/selectors/folders.ts (FoldersPanel) exclusively for folder
 * mechanics — no folder selectors are redeclared here.
 */

/**
 * Read the SPA's own idea of "which conversation is currently open" straight
 * from zustand's persisted localStorage cache (`conversation-storage` — see
 * src/chatState.ts, which clears this exact key between tests). There is no
 * DOM hook or URL param for this: the app keeps the address at /chat and
 * switches conversations client-side (confirmed in
 * tests/web/auth/rag/rag-attachment.spec.ts), and this suite never sends a
 * message, so there is no `data-chat-message-id` anchor to key off either.
 */
async function currentConversationId(page: Page): Promise<string> {
  return page.evaluate(() => {
    try {
      const raw = localStorage.getItem('conversation-storage');
      const parsed = raw
        ? (JSON.parse(raw) as { state?: { currentConversation?: { conversation_id?: string } | null } })
        : null;
      return parsed?.state?.currentConversation?.conversation_id ?? '';
    } catch {
      return '';
    }
  });
}

interface ConversationSummary {
  conversation_id: string;
  note_ids?: string[];
}

/** `GET /conversations` returns a bare array in some builds and `{conversations: []}`
 *  in others (mirrors the dual-shape handling `noteList()` does for `/notes` in
 *  src/selectors/folders.ts). */
function conversationList(
  json: ConversationSummary[] | { conversations?: ConversationSummary[] } | null,
): ConversationSummary[] {
  if (Array.isArray(json)) return json;
  return json?.conversations ?? [];
}

/** Find one conversation by id through the browser's authenticated session. */
async function findConversation(page: Page, conversationId: string): Promise<ConversationSummary | undefined> {
  const res = await apiGet<ConversationSummary[] | { conversations?: ConversationSummary[] }>(
    page,
    `${urls.api}/conversations`,
  );
  return conversationList(res.json).find((c) => c.conversation_id === conversationId);
}

test.describe('web · папки · закрепление и прикрепление к чату', () => {
  // Folders THIS test created, so cleanup below removes only its own debris.
  let created: string[] = [];

  /** Create a folder and register it for cleanup in one step (mirrors folder-crud.spec.ts). */
  async function createTracked(
    folders: FoldersPanel,
    name: string,
    files: { name: string; mimeType: string; buffer: Buffer }[] = [],
  ): Promise<void> {
    created.push(name);
    await folders.createFolder(name, files);
  }

  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    created = [];
    const app = new WebApp(page);
    await app.gotoChat();
  });

  // Cleanup by NAME, not by prefix: playwright.config.ts runs fullyParallel with
  // up to 4 workers and every web-auth test signs into the SAME account, so a
  // prefix-wide sweep here could delete a folder another test is still working
  // with. See folder-crud.spec.ts's afterEach for the full rationale;
  // deleteStaleFolders is only the age-gated safety net for debris left behind
  // by an interrupted earlier run.
  test.afterEach(async ({ page }) => {
    await deleteFoldersByNames(page, created).catch(() => {});
    await deleteStaleFolders(page).catch(() => {});
  });

  test('закрепление поднимает папку наверх списка, открепление снимает его', async ({ page }) => {
    const folders = new FoldersPanel(page);
    await folders.open();

    const nameA = uniqueFolderName('pin-a');
    const nameB = uniqueFolderName('pin-b');
    await createTracked(folders, nameA);
    await createTracked(folders, nameB);
    await expect(folders.row(nameA), `папка "${nameA}" должна появиться в сайдбаре после создания`).toBeVisible({
      timeout: 20_000,
    });
    await expect(folders.row(nameB), `папка "${nameB}" должна появиться в сайдбаре после создания`).toBeVisible({
      timeout: 20_000,
    });

    /** Names of OUR OWN folders, top to bottom — filters out a human tester's
     *  real folders that may be interleaved anywhere in the list. */
    const ourOrder = async (): Promise<string[]> =>
      (await folders.visibleRowNames()).filter((n) => n.startsWith(FOLDER_PREFIX));

    // Fix the ACTUAL order first — a fresh folder usually lands on top, but the
    // test must not assume which of nameA/nameB that is.
    const initialOrder = await ourOrder();
    const posA = initialOrder.indexOf(nameA);
    const posB = initialOrder.indexOf(nameB);
    expect(
      posA,
      `папка "${nameA}" должна быть среди наших папок; видно: ${initialOrder.join(', ')}`,
    ).toBeGreaterThanOrEqual(0);
    expect(
      posB,
      `папка "${nameB}" должна быть среди наших папок; видно: ${initialOrder.join(', ')}`,
    ).toBeGreaterThanOrEqual(0);

    // Pin whichever of the two is NOT first.
    const target = posA < posB ? nameB : nameA;
    const other = target === nameA ? nameB : nameA;

    await folders.openRowMenu(target);
    await folders.menuItem('Закрепить папку').click();

    await expect(
      folders.pinnedMarker(target),
      `у папки "${target}" должен появиться значок закрепления после «Закрепить папку»`,
    ).toBeVisible({ timeout: 10_000 });

    await expect(async () => {
      const order = await ourOrder();
      expect(
        order[0],
        `после закрепления "${target}" должна стать первой среди наших папок; видно: ${order.join(', ')}`,
      ).toBe(target);
    }).toPass({ timeout: 10_000 });

    await expect(async () => {
      const notes = await listNotes(page);
      const note = notes.find((n) => n.name === target);
      expect(note?.is_pinned, `в /notes у папки "${target}" is_pinned должен стать true после закрепления`).toBe(
        true,
      );
    }).toPass({ timeout: 10_000 });

    // The row menu's own label must have flipped to the unpin phrasing.
    await folders.openRowMenu(target);
    await expect(
      folders.menuItem('Открепить папку'),
      `меню папки "${target}" должно предлагать «Открепить папку» после закрепления`,
    ).toBeVisible({ timeout: 10_000 });
    await folders.menuItem('Открепить папку').click();

    await expect(
      folders.pinnedMarker(target),
      `у папки "${target}" значок закрепления должен исчезнуть после «Открепить папку»`,
    ).toBeHidden({ timeout: 10_000 });

    await expect(async () => {
      const notes = await listNotes(page);
      const note = notes.find((n) => n.name === target);
      expect(
        Boolean(note?.is_pinned),
        `в /notes у папки "${target}" is_pinned должен стать false/undefined после открепления`,
      ).toBe(false);
    }).toPass({ timeout: 10_000 });

    // Deliberately NOT asserting that the list returns to its exact original
    // order. The product never promises that: unpin is an optimistic local
    // reorder (noteStore.ts moveNotePin) that puts the folder at the TOP of the
    // unpinned block rather than back into its former slot, and there is no
    // refetch afterwards to reconcile with the server. Demanding the old order
    // would be the TEST inventing a requirement — what actually matters, and is
    // asserted above, is that the pin came off in both the UI and /notes.
    // Both folders must still be listed, though — unpinning must not drop one.
    const finalOrder = await ourOrder();
    expect(finalOrder, `папка "${target}" должна остаться в списке после открепления`).toContain(target);
    expect(finalOrder, `папка "${other}" не должна пропасть из списка после операций с закреплением`).toContain(other);
  });

  test('папка, прикреплённая к чату, остаётся прикреплённой после перезагрузки', async ({ page }) => {
    test.setTimeout(120_000); // robustReload alone budgets up to ~110s on a flaky reload.

    const app = new WebApp(page);
    const folders = new FoldersPanel(page);
    const name = uniqueFolderName('attach');

    await folders.open();
    // WITH a file, and that is load-bearing. conversations-service works out
    // which notebook was attached by reverse-looking-up every file_id to its
    // owning note (handlers/note.go AttachNotebookToConversation): an EMPTY
    // folder sends no file ids, so nothing server-side ever records it as
    // attached and `note_ids` stays empty — the composer badge would then be
    // pure client state and this test would assert an illusion. One tiny text
    // file is enough; no wait for RAG indexing is needed, because the attach
    // gate `canAttachNotebook` is currently a `() => true` stub
    // (notebookAttach.ts:19), so an unprocessed folder still attaches.
    await createTracked(folders, name, [
      {
        name: 'e2e-folder-attach.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Папка с файлом: прикрепление должно сохраняться на сервере.', 'utf8'),
      },
    ]);
    await expect(folders.row(name), `папка "${name}" должна появиться в сайдбаре после создания`).toBeVisible({
      timeout: 20_000,
    });

    await app.ensureChatsTab();
    await app.startNewChat();

    await folders.attachToChat(name); // asserts the composer's "1" badge itself

    // By the time the badge above turned "1", NotebookModal.persistSelection
    // must already have materialized the virtual draft into a real
    // conversation: maracuya_web's `targetConversationId = conversationId ||
    // (await ensureConversationId?.())` (NotebookModal.tsx) AWAITS
    // ensureRealConversationId — which calls materializeVirtualNewChat, a real
    // `POST /conversations` (src/lib/virtualNewChat.ts) — BEFORE it ever calls
    // `addNotebooksApi` (the `POST /notebooks/:id`). So materialization happens
    // strictly BEFORE the notebooks POST, not after — a virtual/unmaterialized
    // chat is never the target of that call. Read the id the SPA itself now
    // has, then confirm materialization SERVER-SIDE instead of trusting the
    // client optimistic state.
    const conversationId = await currentConversationId(page);
    expect(
      conversationId,
      'после прикрепления папки должен появиться реальный conversation_id — виртуальный черновик должен был материализоваться',
    ).toBeTruthy();

    try {
      const beforeReload = await findConversation(page, conversationId);
      expect(
        beforeReload,
        `материализованный чат "${conversationId}" должен быть виден в GET /conversations сразу после прикрепления`,
      ).toBeTruthy();

      await app.robustReload(app.composer());
      await app.ensureChatsTab();

      await expect(
        folders.composerToggle(),
        'счётчик подключённых папок на композере должен снова показать 1 после перезагрузки',
      ).toContainText('1', { timeout: 20_000 });

      // The badge above can be telling the truth, or it can simply be echoing
      // zustand's persisted `conversation-storage` cache (conversationStore.ts
      // keeps `currentConversation` — including the client-computed
      // attached_notebook_ids — across reloads via its `partialize`, and its
      // `mergeConversation` falls back to that cached value whenever a fresh
      // fetch does not carry a replacement). Cross-check against the backend's
      // OWN record instead of trusting the UI. Note for a FILE-LESS folder
      // specifically: `note_ids` is expected to come back EMPTY here, because
      // conversations-service's AttachNotebookToConversation handler derives
      // which notebook was attached purely by reverse-looking-up each
      // `file_id` to its owning note — with zero files there is nothing to
      // look up, so nothing server-side ever identifies this folder as
      // attached (this is not reload-specific: it is already true immediately
      // after attaching, before any reload). The badge surviving reload is a
      // client-only illusion in that case, not a confirmed persisted fact.
      const afterReload = await findConversation(page, conversationId);
      expect(
        afterReload,
        `чат "${conversationId}" должен по-прежнему существовать в GET /conversations после перезагрузки`,
      ).toBeTruthy();
      expect(
        afterReload?.note_ids ?? [],
        `backend должен подтверждать прикреплённую папку "${name}" через note_ids на чате "${conversationId}", ` +
          'но для ПУСТОЙ папки (без файлов) вложение не оставляет на сервере никакого следа — бейдж «1» после ' +
          'перезагрузки держится только на локальном кэше localStorage["conversation-storage"], а не на данных сервера',
      ).not.toEqual([]);
    } finally {
      // Unlike the folder-CRUD suite, this test ALSO creates a real, permanent
      // conversation as a side effect of materialization — clean it up so prod
      // does not accumulate empty "Новый чат" debris.
      if (conversationId) {
        await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
      }
    }
  });
});

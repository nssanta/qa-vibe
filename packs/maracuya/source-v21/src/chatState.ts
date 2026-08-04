import type { Page } from '@playwright/test';

/**
 * Wipe the chat state the app persists in localStorage, so one test cannot leak
 * a composer draft into the next.
 *
 * Why this is needed at all: both authed harnesses log in ONCE per worker and
 * hand every test the SAME page (see fixtures/authedWeb.ts and fixtures/tier.ts —
 * the httpOnly session cookie only authenticates the page that received it, so a
 * fresh page per test is not an option). Re-navigating in beforeEach rebuilds the
 * React stores, but NOT what they read back from localStorage:
 *
 *   - `conversation-storage` — zustand-persisted conversationStore. Its
 *     partialize (maracuya_web conversationStore.ts:1280-1285) explicitly keeps
 *     `virtualNewChatDraft`, i.e. an unsent "Новый чат" draft — attachments and
 *     all — survives a reload and comes back in the next test.
 *   - `chat_draft_text_<id>` / `chat_draft_files_<id>` — per-conversation drafts
 *     (chat-main.tsx:1029 and the restore path around :1370), which re-hydrate
 *     uploads via setUploads(...) when that conversation is opened again.
 *
 * Symptom this fixes: tests that pass alone go red partway through a long run,
 * because they inherit a draft from a neighbour. Confirmed on live prod — the
 * RAG "after F5" test is green on its own and red right after the test before it.
 *
 * NOT a workaround for a product defect: the composer wiping an attachment on its
 * own (tests/web/auth/attachments/composer-survives-tab-switch.spec.ts) is a real
 * bug and still fails after this cleanup. This only removes cross-test bleed.
 */
export async function clearPersistedChatState(page: Page): Promise<void> {
  try {
    await page.evaluate(() => {
      // Whole key, not a surgical edit of the draft field: every test starts with
      // gotoChat()/startNewChat() anyway, so nothing here is worth preserving,
      // and reaching into the persisted shape would break on any store change.
      localStorage.removeItem('conversation-storage');
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('chat_draft_')) localStorage.removeItem(key);
      }
    });
  } catch {
    // Page not on the app origin yet (or already closed) — nothing persisted to
    // clear, and failing the fixture over housekeeping would be worse than a no-op.
  }
}

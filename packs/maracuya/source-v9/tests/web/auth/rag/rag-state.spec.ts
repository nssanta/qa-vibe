import type { Page } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { urls } from '../../../../src/config';
import { apiGet, apiPost, apiDelete, type ApiResponse } from '../../../../src/inPageApi';

/**
 * The conversation `is_rag` flag: it's a real, persisted per-conversation
 * setting, but the frontend never forwards it into the `ask` request body (the
 * routing decision is server-side). Ported from the A suite's
 * `tests/web/auth/rag/rag-state.spec.ts` — no inference involved, so no
 * `requireSpendAllowed()` gate.
 */

/**
 * `src/inPageApi.ts` exposes GET/POST/DELETE only, no PATCH — a local helper in
 * the same in-page-`fetch` shape (credentialed, browser-native), kept here
 * rather than editing the shared module (PORTING_GUIDE rule #1: extend
 * locally, don't touch `src/**`).
 */
async function apiPatch<T = unknown>(page: Page, url: string, body: unknown): Promise<ApiResponse<T>> {
  return page.evaluate(
    async ({ u, b }): Promise<ApiResponse<T>> => {
      try {
        const r = await fetch(u, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(b ?? {}),
        });
        let json: T | null = null;
        try {
          json = (await r.json()) as T;
        } catch {
          json = null;
        }
        return { status: r.status, ok: r.ok, json };
      } catch {
        return { status: -1, ok: false, json: null };
      }
    },
    { u: url, b: body },
  );
}

interface ConversationResp {
  conversation_id?: string;
  is_rag?: boolean;
}

test.describe('web · auth · RAG · флаг is_rag диалога', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('PATCH is_rag сохраняется и виден при GET (true → false → true)', async ({ page }) => {
    const created = await apiPost<ConversationResp>(page, `${urls.api}/conversations`, {
      topic: `e2e-rag-state-${Date.now()}`,
      bots: [],
    });
    expect(created.ok, `POST /conversations → ${created.status}`).toBeTruthy();
    const conversationId = created.json?.conversation_id ?? '';
    expect(conversationId, 'conversation_id created').toBeTruthy();
    // New conversations default to is_rag: true (matches A, confirmed live on dev).
    expect(created.json?.is_rag, 'new conversation defaults to is_rag=true').toBe(true);

    try {
      // ── is_rag: false ──────────────────────────────────────────────────────
      const patchFalse = await apiPatch<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`, {
        is_rag: false,
      });
      expect(patchFalse.ok, `PATCH is_rag=false → ${patchFalse.status}`).toBeTruthy();
      expect(patchFalse.json?.is_rag).toBe(false);

      const afterFalse = await apiGet<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`);
      expect(afterFalse.ok, `GET /conversations/:id → ${afterFalse.status}`).toBeTruthy();
      expect(afterFalse.json?.is_rag).toBe(false);

      // ── is_rag: true ───────────────────────────────────────────────────────
      const patchTrue = await apiPatch<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`, {
        is_rag: true,
      });
      expect(patchTrue.ok, `PATCH is_rag=true → ${patchTrue.status}`).toBeTruthy();
      expect(patchTrue.json?.is_rag).toBe(true);

      const afterTrue = await apiGet<ConversationResp>(page, `${urls.api}/conversations/${conversationId}`);
      expect(afterTrue.ok, `GET /conversations/:id → ${afterTrue.status}`).toBeTruthy();
      expect(afterTrue.json?.is_rag).toBe(true);
    } finally {
      // Cleanup — the conversation was created only for this test.
      await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => {});
    }
  });

  test(
    'в теле ask нет поля `rag` — ожидаемо: маршрутизация RAG выполняется на сервере (applyRAGRoutingPolicy)',
    async ({ page }) => {
      const app = new WebApp(page);
      await app.startNewChat();
      const askRequest = page.waitForRequest(
        (req) => req.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(req.url()).pathname),
        { timeout: 60_000 },
      );
      await app.sendMessage('contract check: the server owns RAG routing');
      const request = await askRequest;
      const body = request.postDataJSON() as Record<string, unknown>;

      expect(body).not.toHaveProperty('rag');
    },
  );
});

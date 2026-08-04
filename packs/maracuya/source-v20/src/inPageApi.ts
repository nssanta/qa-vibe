import type { Page } from '@playwright/test';

export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  json: T | null;
}

/**
 * GET `url` from INSIDE the page, so it uses the browser's authenticated session.
 *
 * After a real UI login the session lives as an httpOnly cookie in the browser's
 * own cookie store — but Playwright's APIRequestContext (`page.request`) and
 * `context.cookies()` do not see it, so `page.request` gets 401. An in-page
 * `fetch(..., { credentials: 'include' })` sends the cookie exactly as the SPA
 * does, which is both correct and faithful to real usage.
 */
export async function apiGet<T = unknown>(page: Page, url: string): Promise<ApiResponse<T>> {
  return page.evaluate(async (u): Promise<ApiResponse<T>> => {
    try {
      const r = await fetch(u, { credentials: 'include' });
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
  }, url);
}

/** POST JSON from inside the page (uses the browser's authenticated session). */
export async function apiPost<T = unknown>(page: Page, url: string, body: unknown): Promise<ApiResponse<T>> {
  return page.evaluate(
    async ({ u, b }): Promise<ApiResponse<T>> => {
      try {
        const r = await fetch(u, {
          method: 'POST',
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

/** DELETE from inside the page (uses the browser's authenticated session). */
export async function apiDelete<T = unknown>(page: Page, url: string): Promise<ApiResponse<T>> {
  return page.evaluate(async (u): Promise<ApiResponse<T>> => {
    try {
      const r = await fetch(u, { method: 'DELETE', credentials: 'include' });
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
  }, url);
}

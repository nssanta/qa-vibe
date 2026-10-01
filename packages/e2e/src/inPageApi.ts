import type { Page } from "@playwright/test";

/** Унифицированный результат in-page запроса к API. */
export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  json: T | null;
}

/** GET from the page origin with the current browser credentials and CORS policy. */
export async function apiGet<T = unknown>(
  page: Page,
  url: string,
): Promise<ApiResponse<T>> {
  return page.evaluate(async (u): Promise<ApiResponse<T>> => {
    try {
      const r = await fetch(u, { credentials: "include" });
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

/** POST JSON from the page origin using the same browser/CORS semantics as the app. */
export async function apiPost<T = unknown>(
  page: Page,
  url: string,
  body?: unknown,
): Promise<ApiResponse<T>> {
  return page.evaluate(
    async ({ u, b }): Promise<ApiResponse<T>> => {
      try {
        const r = await fetch(u, {
          method: "POST",
          credentials: "include",
          headers:
            b === undefined ? {} : { "Content-Type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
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

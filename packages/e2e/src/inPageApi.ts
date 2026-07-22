import type { Page } from "@playwright/test";

/** Унифицированный результат in-page запроса к API. */
export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  json: T | null;
}

/**
 * Выполнить запрос к `url` ИЗНУТРИ страницы, чтобы он ушёл с настоящей
 * сессией браузера.
 *
 * После реального UI-логина сессия живёт как httpOnly-кука в собственном
 * cookie jar браузера — но Playwright-овский `page.request` (APIRequestContext)
 * и `context.cookies()` её не видят (тот же нюанс, что и в
 * `src/auth/captureSession.ts`), поэтому `page.request` получит 401.
 * In-page `fetch(..., { credentials: "include" })` шлёт куку так же, как это
 * делает сам SPA — и корректно, и достоверно повторяет реальное поведение.
 *
 * @param page Страница Playwright с уже установленной сессией (после UI-логина).
 * @param url Полный URL запроса (обычно `${urls.api}/...`).
 * @returns Статус, флаг успеха и распарсенное тело (либо `null`, если это не JSON).
 */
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

/**
 * Выполнить POST `url` с JSON-телом ИЗНУТРИ страницы (см. докстринг `apiGet` —
 * та же причина: реальная httpOnly-сессия браузера, недоступная `page.request`).
 *
 * @param page Страница Playwright с уже установленной сессией (после UI-логина).
 * @param url Полный URL запроса (обычно `${urls.api}/...`).
 * @param body Тело запроса — будет сериализовано в JSON (`undefined` — без тела).
 * @returns Статус, флаг успеха и распарсенное тело (либо `null`, если это не JSON).
 */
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

import type { APIRequestContext } from "@playwright/test";
import { test, expect, requireAdminAuth } from "../../src/fixtures/admin";
import { urls, auth } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./sections.meta";

annotateScenario(test, meta);

/**
 * Обменивает refresh-токен админа (`E2E_ADMIN_TOKEN`) на короткоживущий
 * access-токен через тот же публичный `POST /admin/refresh`, которым
 * пользуется само admin-приложение при загрузке (см. `src/fixtures/admin.ts`
 * — та же переменная сеется в sessionStorage для UI-сценариев). Нужен для
 * прямых API-проверок разделов админки в обход UI: у нас нет исходников
 * фронтенда admin-панели (см. докстринг `.meta.ts`), поэтому селекторы её
 * нав-пунктов недостижимы для честной автоматизации.
 *
 * @param request `page.request` текущего теста.
 * @returns Access-токен (`Authorization: Bearer <...>`).
 */
async function fetchAdminAccessToken(
  request: APIRequestContext,
): Promise<string> {
  const res = await request.post(`${urls.api}/admin/refresh`, {
    data: { refresh_token: auth.adminToken },
  });
  expect(res.ok(), `POST /admin/refresh → ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { access_token?: string };
  expect(
    body.access_token,
    "ответ /admin/refresh должен содержать access_token",
  ).toBeTruthy();
  return body.access_token!;
}

test.describe("admin · API · разделы за пределами «Пользователи»", () => {
  test.beforeEach(() => requireAdminAuth());

  test("аналитика: сводка по пользователям доступна", async ({ page }) => {
    const token = await fetchAdminAccessToken(page.request);
    const res = await page.request.get(
      `${urls.api}/admin/analytics/users/summary`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(
      res.ok(),
      `GET /admin/analytics/users/summary → ${res.status()}`,
    ).toBeTruthy();
  });

  test("агенты: список ботов для админки доступен", async ({ page }) => {
    const token = await fetchAdminAccessToken(page.request);
    const res = await page.request.get(`${urls.api}/admin/agents/list`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `GET /admin/agents/list → ${res.status()}`).toBeTruthy();
  });

  test("администраторы: реестр админов доступен", async ({ page }) => {
    const token = await fetchAdminAccessToken(page.request);
    const res = await page.request.get(`${urls.api}/admin/admins`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `GET /admin/admins → ${res.status()}`).toBeTruthy();
    const admins = (await res.json()) as unknown;
    expect(
      Array.isArray(admins),
      "ответ /admin/admins должен быть массивом администраторов",
    ).toBeTruthy();
  });
});

import { test, expect, requireAdminAuth } from '../../src/fixtures/admin';
import { urls } from '../../src/config';
import { fetchAdminTokens } from '../../src/auth/adminAuth';

/**
 * A short-lived admin access token from a FRESH login (see auth/adminAuth.ts).
 * We use the access token the login returns directly instead of exchanging a
 * baked refresh token via /admin/refresh — the gateway rotates refresh tokens,
 * so a baked one 401s. Needed to check admin sections directly through the API:
 * the admin panel frontend is a separate, not-our repo, so its nav
 * selectors/labels can't be verified against real markup.
 */
async function adminAccessToken(): Promise<string> {
  return (await fetchAdminTokens()).accessToken;
}

/** Last-30-days date range as the summary endpoint expects it (from=&to=, YYYY-MM-DD). */
function last30Days(): { from: string; to: string } {
  const toDate = new Date();
  const fromDate = new Date(toDate.getTime() - 30 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date): string => d.toISOString().slice(0, 10);
  return { from: fmt(fromDate), to: fmt(toDate) };
}

test.describe('admin · API · разделы помимо "Пользователей"', () => {
  test.beforeEach(() => requireAdminAuth());

  test('аналитика: сводка по пользователям доступна', async ({ page }) => {
    const token = await adminAccessToken();
    // The endpoint requires a from/to date range (GET .../summary?from=&to=) —
    // without it the gateway returns 400.
    const { from, to } = last30Days();
    const res = await page.request.get(`${urls.api}/admin/analytics/users/summary?from=${from}&to=${to}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `GET /admin/analytics/users/summary → ${res.status()}`).toBeTruthy();
  });

  test('агенты: список ботов для админ-панели доступен', async ({ page }) => {
    const token = await adminAccessToken();
    const res = await page.request.get(`${urls.api}/admin/agents/list`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `GET /admin/agents/list → ${res.status()}`).toBeTruthy();
  });

  test('админы: реестр администраторов доступен', async ({ page }) => {
    const token = await adminAccessToken();
    const res = await page.request.get(`${urls.api}/admin/admins`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `GET /admin/admins → ${res.status()}`).toBeTruthy();
    const admins = (await res.json()) as unknown;
    expect(Array.isArray(admins), '/admin/admins response should be an array of admins').toBeTruthy();
  });
});

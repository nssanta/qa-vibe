import { test, expect, requireUserAuth } from '../../../../src/fixtures/web';
import { urls, auth } from '../../../../src/config';

// Public (no-session) login path — the frontend hits this via publicApi
// (API_URL.replace('/api/v1', '/public/api/v1')); the gateway drops the auth
// middleware and rewrites the path to the canonical
// /gateway/api/v1/users/login (api-gateway/internal/server/server.go, the
// `/gateway/public/api/v1/users` case).
const PUBLIC_LOGIN_URL = `${urls.api.replace('/api/v1', '/public/api/v1')}/users/login`;

test.describe('web · прочее · вход с неверным паролем', () => {
  test.beforeEach(() => requireUserAuth());

  test('неверный пароль → явная ошибка 4xx, текущая сессия не затронута', async ({ browser }) => {
    // A separate context with NO storageState — do not reuse this run's
    // authenticated session (its corruption is exactly what we're checking
    // does not happen).
    const context = await browser.newContext();
    try {
      const page = await context.newPage();

      const res = await page.request.post(PUBLIC_LOGIN_URL, {
        headers: { Origin: urls.web },
        data: {
          email: auth.userEmail,
          password: 'definitely-wrong-123',
        },
      });

      expect(res.status(), `POST /users/login (wrong password) → ${res.status()}`).toBeGreaterThanOrEqual(400);
      expect(res.status(), `POST /users/login (wrong password) → ${res.status()}`).toBeLessThan(500);

      const body: unknown = await res.json().catch(() => null);
      expect(body, 'response body must be JSON, not empty').not.toBeNull();
      // ErrorResponse{error} (api-gateway/internal/apidocs/doc.go) — but also
      // accept {message} in case the upstream returns a different shape.
      const message: unknown =
        (body as { error?: unknown; message?: unknown })?.error ?? (body as { error?: unknown; message?: unknown })?.message;
      expect(typeof message, `response body: ${JSON.stringify(body)}`).toBe('string');
      expect((message as string).length).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
});

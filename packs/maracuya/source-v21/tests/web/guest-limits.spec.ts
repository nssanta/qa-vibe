import { test, expect } from '../../src/fixtures/web';
import { capabilities } from '../../src/capabilities';
import { urls } from '../../src/config';

/**
 * Guest entitlement gates, asserted at the gateway API (deterministic, no UI
 * flake). The guest policy (api-gateway guest_policy.go) runs as middleware
 * before routing, so forbidden actions return 403 GUEST_FORBIDDEN regardless of
 * body — a guest may only read the catalog and drive its single conversation.
 */
test.describe('web · гостевые ограничения', () => {
  test.beforeEach(() => {
    expect(capabilities().guestOk, '[GUEST_BOOTSTRAP_FAILED] gateway/Redis did not create a guest session').toBe(true);
  });

  test('сессия — гостевая', async ({ page }) => {
    const meBase = urls.api.replace('/api/v1', '/private/api/v1');
    const res = await page.request.get(`${meBase}/users/me`);
    expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
    const me = (await res.json()) as { role?: string };
    expect(me.role).toBe('guest');
  });

  test('не может загружать файлы', async ({ page }) => {
    const res = await page.request.post(`${urls.api}/files/upload/bulk`, { data: {} });
    expect(res.status(), 'guest file upload must be forbidden').toBe(403);
    expect(await res.text()).toContain('GUEST_FORBIDDEN');
  });

  test('не может создать агента', async ({ page }) => {
    const res = await page.request.post(`${urls.api}/bots/create`, { data: { name: 'e2e-guest' } });
    expect(res.status(), 'guest agent creation must be forbidden').toBe(403);
    expect(await res.text()).toContain('GUEST_FORBIDDEN');
  });
});

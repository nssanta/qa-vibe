import { urls, auth } from '../config';

/**
 * Fresh super-admin login for the authed admin tier.
 *
 * The gateway rotates/invalidates admin refresh tokens (single active token per
 * admin), so a pre-baked E2E_ADMIN_TOKEN is unreliable — any later login (even
 * the admin-login-flow spec itself) invalidates it, and /admin/refresh then
 * returns 401. So each run logs in fresh with E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD
 * and uses the tokens that login returns directly. POST /admin/login responds
 * with `{ admin, tokens: { access_token, refresh_token } }`.
 */
export interface AdminTokens {
  accessToken: string;
  refreshToken: string;
}

export function adminCredsPresent(): boolean {
  return !!auth.adminEmail && !!auth.adminPassword;
}

export async function fetchAdminTokens(): Promise<AdminTokens> {
  if (!adminCredsPresent()) {
    throw new Error('admin login requires E2E_ADMIN_EMAIL + E2E_ADMIN_PASSWORD');
  }
  const res = await fetch(`${urls.api}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: auth.adminEmail, password: auth.adminPassword }),
  });
  if (!res.ok) throw new Error(`admin login failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { tokens?: { access_token?: string; refresh_token?: string } };
  const accessToken = body.tokens?.access_token ?? '';
  const refreshToken = body.tokens?.refresh_token ?? '';
  if (!accessToken || !refreshToken) throw new Error('admin login response missing tokens');
  return { accessToken, refreshToken };
}

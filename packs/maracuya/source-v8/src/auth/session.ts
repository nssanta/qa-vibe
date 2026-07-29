import type { Cookie } from '@playwright/test';
import { auth } from '../config';
import { requestLoginCode, verifyCode } from './gateway';
import { retrieveVerificationCode } from './codeRetriever';

export interface LoginResult {
  cookies: Cookie[];
  user: Record<string, unknown>;
}

/**
 * Passwordless email-code login via the gateway API: request a code, read it
 * back through the configured strategy (e.g. grafana), and verify. Used for
 * headless provisioning and the generic authed user. Returns null when no code
 * can be obtained. The account is created implicitly on first verify.
 */
export async function apiLoginByEmail(email: string): Promise<LoginResult | null> {
  const requestedAt = Date.now();
  // With the env strategy the code was requested out-of-band and pasted in;
  // re-requesting here would regenerate (invalidate) it.
  if (auth.codeStrategy !== 'env') {
    await requestLoginCode(email);
  }
  const code = await retrieveVerificationCode(email, requestedAt);
  if (!code) return null;
  const session = await verifyCode(email, code);
  return { cookies: session.cookies, user: session.user };
}

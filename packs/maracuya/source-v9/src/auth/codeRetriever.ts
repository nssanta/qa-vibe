import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { auth } from '../config';
import { fetchLoginCodeFromGrafana } from './grafana';

const run = promisify(execFile);

/**
 * Obtain the emailed verification code for `email` using the configured strategy.
 * `requestedAtMs` is when the code request was issued (used by the grafana
 * strategy to window the log query). Returns null when no code can be obtained
 * (login tier then self-skips).
 */
export async function retrieveVerificationCode(
  email: string,
  requestedAtMs: number = Date.now(),
): Promise<string | null> {
  switch (auth.codeStrategy) {
    case 'env':
      return auth.verificationCode || null;
    case 'mongo':
      return retrieveFromMongo(email);
    case 'grafana':
      return fetchLoginCodeFromGrafana(email, requestedAtMs);
    case 'none':
    default:
      return null;
  }
}

/**
 * Read `verification_code` for the user from MongoDB via `mongosh`.
 * E2E_MONGO_URI must point at a reachable mongo (e.g. an SSH-tunnelled prod, or a
 * local dev mongo). Requires `mongosh` on PATH.
 */
async function retrieveFromMongo(email: string): Promise<string | null> {
  if (!auth.mongoUri) throw new Error('E2E_CODE_STRATEGY=mongo but E2E_MONGO_URI is empty');
  const script =
    `const u = db.getSiblingDB('users_db').users.findOne(` +
    `{ email: ${JSON.stringify(email)} }, { verification_code: 1 });` +
    `print(u && u.verification_code ? u.verification_code : '');`;
  try {
    const { stdout } = await run('mongosh', [auth.mongoUri, '--quiet', '--eval', script], {
      timeout: 15_000,
    });
    const code = stdout.trim().split(/\r?\n/).pop()?.trim() ?? '';
    return code || null;
  } catch (err) {
    throw new Error(`mongo code retrieval failed: ${(err as Error).message}`);
  }
}

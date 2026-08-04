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
    // На Windows `npm i -g mongosh` кладёт на PATH не .exe, а mongosh.cmd, и
    // execFile без shell такой файл запустить не может — с Node 18.20/20.12
    // (фикс CVE-2024-27980) это запрещено принципиально. Тестировщик получал бы
    // `spawn mongosh ENOENT`, что читается как «монга недоступна», хотя причина
    // в запуске. shell:true тут хуже: шелл заново распарсит --eval со скриптом,
    // кавычками и `$`.
    const bin = process.platform === 'win32' ? 'mongosh.cmd' : 'mongosh';
    const { stdout } = await run(bin, [auth.mongoUri, '--quiet', '--eval', script], {
      timeout: 15_000,
    });
    const code = stdout.trim().split(/\r?\n/).pop()?.trim() ?? '';
    return code || null;
  } catch (err) {
    throw new Error(`mongo code retrieval failed: ${(err as Error).message}`);
  }
}

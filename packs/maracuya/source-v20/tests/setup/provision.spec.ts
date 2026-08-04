import { test, expect } from '@playwright/test';
import { auth, tierEmails } from '../../src/config';
import { PAID_TIERS } from '../../src/tiers';
import { apiLoginByEmail } from '../../src/auth/session';

/**
 * Provision the tier test accounts: log each E2E_EMAIL_<TIER> in via the API
 * (code read through the configured strategy, e.g. Grafana). Passwordless verify
 * creates the account if it did not exist, so afterwards the operator can find
 * each email in the admin panel and assign its subscription.
 *
 * Gated behind E2E_PROVISION so it only runs via `npm run create-accounts`, never
 * as part of a normal `npm run qa` (where it would clash with the per-test logins).
 */
test('подготовка тарифных аккаунтов (создаются при первом входе)', async () => {
  test.skip(process.env.E2E_PROVISION !== '1', 'run via `npm run create-accounts` (sets E2E_PROVISION=1)');
  test.skip(auth.codeStrategy === 'none', 'set E2E_CODE_STRATEGY to provision accounts');
  test.setTimeout(180_000);

  const results: string[] = [];
  for (const tier of PAID_TIERS) {
    const email = tierEmails[tier];
    if (!email) {
      results.push(`${tier}: no E2E_EMAIL_${tier.toUpperCase()} — skipped`);
      continue;
    }
    try {
      const res = await apiLoginByEmail(email);
      if (!res) {
        results.push(`${tier}: ${email} — NO CODE (is LOG_LOGIN_CODES live and GRAFANA_PASSWORD set?)`);
        continue;
      }
      const u = res.user as { id?: string; _id?: string; role?: string };
      results.push(`${tier}: ${email} — OK (id ${u.id ?? u._id ?? '?'}, role ${u.role ?? '?'})`);
    } catch (err) {
      results.push(`${tier}: ${email} — FAILED ${(err as Error).message}`);
    }
  }

  // eslint-disable-next-line no-console
  console.log('\n[create-accounts] login results:\n  ' + results.join('\n  ') +
    '\n  next: open the admin panel, find each email, assign air/plus/pro (free needs no grant).\n');

  expect(results.some((r) => r.includes('— OK')), 'no tier account could be logged in').toBeTruthy();
});

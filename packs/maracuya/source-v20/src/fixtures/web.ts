import { test as base, expect } from '@playwright/test';
import { blockAnalytics } from '../net';
import { capabilities } from '../capabilities';
import { auth, flags, grafana, tierEmails } from '../config';
import { isPaidTier, type PaidTier } from '../tiers';

/**
 * Web test fixture. Blocks analytics on every page. The `web-auth` project points at
 * the authenticated storage state; use `requireUserAuth()` at the top of a test to
 * self-skip when no real user session was established by global-setup.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    await blockAnalytics(page);
    await use(page);
  },
});

export { expect };

/** Skip the current test unless global-setup established an authenticated user session. */
export function requireUserAuth(): void {
  if (!capabilities().userAuth) {
    throw new Error('[PRECHECK_AUTH] no authenticated user session — check E2E_USER_EMAIL and E2E_CODE_STRATEGY');
  }
}

/**
 * The paid tier of the current project, read from its `metadata.tier`.
 * Only the web-<tier> projects set this; anything else throws (a wiring bug).
 */
export function projectTier(): PaidTier {
  const tier = test.info().project.metadata?.tier;
  if (typeof tier !== 'string' || !isPaidTier(tier)) {
    throw new Error(`project "${test.info().project.name}" has no valid metadata.tier`);
  }
  return tier;
}

/** The login email for the current project's tier (E2E_EMAIL_<TIER>). */
export function currentTierEmail(): string {
  return tierEmails[projectTier()];
}

/**
 * Skip unless the current tier can be logged in at test time: a tier email is
 * set and the code strategy can fetch a code (for grafana, a password too). The
 * tier specs perform a real UI login per test rather than injecting a session.
 */
export function requireTierAuth(): void {
  const tier = projectTier();
  const email = tierEmails[tier];
  const strategyOk = auth.codeStrategy === 'grafana' ? !!grafana.password : auth.codeStrategy !== 'none';
  if (!email || !strategyOk) {
    throw new Error(
      `[PRECHECK_TIER_AUTH] no login for ${tier}: check E2E_EMAIL_${tier.toUpperCase()} and Grafana code strategy`,
    );
  }
}

/** Skip resource-consuming scenarios unless E2E_ALLOW_SPEND=1 / --allow-spend. */
export function requireSpendAllowed(): void {
  test.skip(
    !flags.allowSpend,
    'resource-consuming scenario — re-run with --allow-spend (E2E_ALLOW_SPEND=1) to include it',
  );
}

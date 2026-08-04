import type { Browser } from '@playwright/test';
import { test, expect } from '../../../../src/fixtures/web';
import { urls, auth, grafana, tierEmails } from '../../../../src/config';
import { PAID_TIERS, TIER_EXPECTATIONS, type PaidTier } from '../../../../src/tiers';
import { loginViaGrafana } from '../../../../src/auth/uiLogin';
import { apiGet } from '../../../../src/inPageApi';
import { blockAnalytics } from '../../../../src/net';

/**
 * Explicit check of tariff-session authorization itself, across all four paid
 * tiers in one file — as opposed to `tests/tiers/entitlements.spec.ts`, which
 * checks the API contract on an ALREADY-authenticated session for whichever
 * one tier its project (web-free/air/plus/pro) happens to be.
 *
 * B has no durable pre-seeded tariff cookie (unlike source A): each tier logs
 * in for real, once per tier, via the same email-OTP UI mechanism as
 * `fixtures/tier` (`loginViaGrafana` + `E2E_EMAIL_<TIER>`). Its own isolated
 * context per tier — not the shared worker-scoped tier page — so this file
 * runs standalone under the `web-auth` project (no `metadata.tier`, so
 * `fixtures/tier`'s `projectTier()` would throw here). A tier with no
 * configured login self-skips individually, same as the tier projects.
 *
 * @param browser Playwright's `browser` fixture.
 * @param tier Paid tier whose login we are verifying.
 */
async function assertTierSession(browser: Browser, tier: PaidTier): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await blockAnalytics(page);
    await loginViaGrafana(page, tierEmails[tier]);

    // (a) the session resolves to a real (non-guest) user.
    const meBase = urls.api.replace('/api/v1', '/private/api/v1');
    const meRes = await apiGet<{ role?: string }>(page, `${meBase}/users/me`);
    expect(meRes.ok, `[${tier}] GET /users/me → ${meRes.status}`).toBeTruthy();
    expect(meRes.json?.role, `[${tier}] tariff session must not resolve to guest`).not.toBe('guest');

    // (b) the plan matches the tier being tested.
    const subRes = await apiGet<{ plan?: string }>(page, `${urls.api}/payments/user/subscription`);
    expect(subRes.ok, `[${tier}] GET /payments/user/subscription → ${subRes.status}`).toBeTruthy();
    expect(
      subRes.json?.plan,
      `[${tier}] account must be provisioned on the ${TIER_EXPECTATIONS[tier].plan} plan`,
    ).toBe(TIER_EXPECTATIONS[tier].plan);
  } finally {
    await context.close();
  }
}

test.describe('web · способы входа · вход в тарифную сессию', () => {
  for (const tier of PAID_TIERS) {
    test(`тариф ${tier}: сессия входит и определяет правильный план`, async ({ browser }) => {
      test.setTimeout(120_000);
      const email = tierEmails[tier];
      const strategyOk = auth.codeStrategy === 'grafana' ? !!grafana.password : auth.codeStrategy !== 'none';
      if (!email || !strategyOk) {
        throw new Error(`[PRECHECK_TIER_AUTH] missing login configuration for ${tier}`);
      }
      await assertTierSession(browser, tier);
    });
  }
});

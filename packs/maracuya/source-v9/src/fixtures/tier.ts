import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { blockAnalytics } from '../net';
import { auth, flags, grafana, tierEmails, urls } from '../config';
import { isPaidTier, type PaidTier } from '../tiers';
import { loginViaGrafana } from '../auth/uiLogin';
import { clearPersistedChatState } from '../chatState';

/** A fresh consent-seeded context has no session banner and no cookies. */
const consentState = {
  cookies: [],
  origins: [{ origin: new URL(urls.web).origin, localStorage: [{ name: 'cookieConsentAccepted', value: 'true' }] }],
};

/** Can this tier be logged in with the current config? */
function tierReady(tier: PaidTier): boolean {
  const email = tierEmails[tier];
  const strategyOk = auth.codeStrategy === 'grafana' ? !!grafana.password : auth.codeStrategy !== 'none';
  return !!email && strategyOk;
}

interface Authed {
  page: Page | null;
}

/**
 * Tier test harness. Logs the project's tier account in ONCE per worker (a real
 * Grafana-code UI login) and hands every test THAT SAME authenticated page. The
 * login page — which live prod renders flakily — is loaded once per run instead
 * of once per test. Reuse must be the same page, not a fresh page from the
 * context: the httpOnly session cookie only authenticates the page that received
 * it (it does not propagate to sibling pages / page.request), so a new page would
 * boot as a guest. Tests re-navigate (gotoChat) to start clean. The dedicated
 * `login-grafana` spec still exercises the full UI login on its own each run.
 */
/**
 * Set when the tier's one-time login code could not be retrieved on THIS machine
 * (e.g. no access to the Grafana logs). The tier tests then self-skip cleanly
 * instead of every one of them erroring with a fixture failure.
 */
let loginUnavailable = false;

export const test = base.extend<object, { authed: Authed }>({
  authed: [
    async ({ browser }, use, workerInfo) => {
      loginUnavailable = false;
      const raw = workerInfo.project.metadata?.tier;
      if (typeof raw !== 'string' || !isPaidTier(raw)) {
        throw new Error(`project "${workerInfo.project.name}" has no valid metadata.tier`);
      }
      let context: BrowserContext | null = null;
      let page: Page | null = null;
      if (tierReady(raw)) {
        context = await browser.newContext({ storageState: consentState });
        page = await context.newPage();
        await blockAnalytics(page);
        try {
          await loginViaGrafana(page, tierEmails[raw]);
        } catch (err) {
          // Couldn't complete login here (usually: the one-time code can't be read
          // from Grafana on this network) — skip the tier tests cleanly instead of
          // erroring every one.
          loginUnavailable = true;
          // eslint-disable-next-line no-console
          console.warn(`[tier:${raw}] login unavailable — tier tests will skip: ${(err as Error).message}`);
          await context.close();
          context = null;
          page = null;
        }
      }
      await use({ page });
      if (context) await context.close();
    },
    // The one-time login can be slow when live prod renders the login page
    // flakily (gotoLogin re-navigates until the form appears); give it room.
    { scope: 'worker', timeout: 240_000 },
  ],

  page: async ({ authed, browser }, use) => {
    if (authed.page) {
      // Same shared-page bleed as in fixtures/authedWeb: the app persists composer
      // drafts (a virtual new-chat draft keeps its attachments) in localStorage,
      // and re-navigating does not clear them. See src/chatState.ts.
      await clearPersistedChatState(authed.page);
      await use(authed.page); // the shared, already-authenticated page
      return;
    }
    // Tier not runnable — a throwaway page so the test can self-skip in its body.
    const context = await browser.newContext({ storageState: consentState });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },
});

export { expect };

/** The paid tier of the current project, from its `metadata.tier`. */
export function projectTier(): PaidTier {
  const raw = test.info().project.metadata?.tier;
  if (typeof raw !== 'string' || !isPaidTier(raw)) {
    throw new Error(`project "${test.info().project.name}" has no valid metadata.tier`);
  }
  return raw;
}

/** Skip unless the current tier can be logged in (email + working code strategy). */
export function requireTierAuth(): void {
  const tier = projectTier();
  if (!tierReady(tier) || loginUnavailable) {
    throw new Error(
      `[PRECHECK_TIER_AUTH] login failed for ${tier} — check E2E_EMAIL_${tier.toUpperCase()}, Grafana and network-health.json`,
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

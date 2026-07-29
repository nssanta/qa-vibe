import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { blockAnalytics } from '../net';
import { auth, flags, grafana, urls } from '../config';
import { loginViaGrafana } from '../auth/uiLogin';
import { clearPersistedChatState } from '../chatState';

/**
 * Authenticated generic-user harness for the `web-auth` project.
 *
 * A plain cookie injection (what global-setup writes to storageState.user)
 * authenticates page.request but NOT the SPA — the app boots as a guest and still
 * shows the login CTA (verified against live prod). So, exactly like fixtures/tier,
 * this logs the generic user (E2E_USER_EMAIL) in ONCE per worker via a real
 * Grafana-code UI login and hands every test THAT SAME authenticated page. The
 * shared page must be reused (not a fresh page from the context): the httpOnly
 * session cookie only authenticates the page that received it. Tests re-navigate
 * (gotoChat) to start clean.
 */

/** A fresh consent-seeded context has no session banner and no cookies. */
const consentState = {
  cookies: [],
  origins: [{ origin: new URL(urls.web).origin, localStorage: [{ name: 'cookieConsentAccepted', value: 'true' }] }],
};

/** Can the generic user be logged in with the current config? */
function userLoginReady(): boolean {
  const strategyOk = auth.codeStrategy === 'grafana' ? !!grafana.password : auth.codeStrategy !== 'none';
  return !!auth.userEmail && strategyOk;
}

interface Authed {
  page: Page | null;
}

/**
 * Set when the one-time login code could not be retrieved on THIS machine (e.g. no
 * access to the Grafana logs the code is read from). The authed tests then self-skip
 * cleanly instead of every one of them erroring with a fixture failure.
 */
let loginUnavailable = false;

export const test = base.extend<object, { authed: Authed }>({
  authed: [
    async ({ browser }, use) => {
      loginUnavailable = false;
      let context: BrowserContext | null = null;
      let page: Page | null = null;
      if (userLoginReady()) {
        context = await browser.newContext({ storageState: consentState });
        page = await context.newPage();
        await blockAnalytics(page);
        try {
          await loginViaGrafana(page, auth.userEmail);
        } catch (err) {
          // Couldn't complete login here (most often: the one-time code can't be
          // pulled from Grafana on this network/machine). Degrade to a clean skip
          // for the authed tests rather than erroring every single one.
          loginUnavailable = true;
          // eslint-disable-next-line no-console
          console.warn(`[authedWeb] generic-user login unavailable — authed tests will skip: ${(err as Error).message}`);
          await context.close();
          context = null;
          page = null;
        }
      }
      await use({ page });
      if (context) await context.close();
    },
    // The one-time login can be slow when live prod renders the login page flakily.
    { scope: 'worker', timeout: 240_000 },
  ],

  page: async ({ authed, browser }, use) => {
    if (authed.page) {
      // Every test gets the SAME page, and the app persists composer drafts
      // (including a virtual new-chat draft WITH its attachments) in
      // localStorage — so without this, one test's leftover draft re-hydrates
      // in the next one. See src/chatState.ts for the exact keys and why
      // re-navigating alone does not clear them.
      await clearPersistedChatState(authed.page);
      await use(authed.page); // the shared, already-authenticated page
      return;
    }
    // No login available — a throwaway page so the test can self-skip in its body.
    const context = await browser.newContext({ storageState: consentState });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },
});

export { expect };

/** Skip unless the generic user can be (and was) logged in on this machine. */
export function requireUserAuth(): void {
  if (!userLoginReady() || loginUnavailable) {
    throw new Error(
      '[PRECHECK_AUTH] generic-user login failed — check E2E_USER_EMAIL, Grafana and network-health.json',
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

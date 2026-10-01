import { blockAnalytics } from "../net";
import { test as base, expect, withScreencast } from "./screencast";
import { applyBrowserStateEnv } from "./browserState";
import { withObserver } from "./observe";

/** Generic browser fixture: no app-specific storage, selectors or auth bootstrap. */
export const test = base.extend({
  page: async ({ page, browserName }, use, testInfo) => {
    await applyBrowserStateEnv(page, browserName, undefined, true);
    if (process.env.QA_BLOCK_ANALYTICS === "1") await blockAnalytics(page);
    await withScreencast(page, browserName, (p) =>
      withObserver(p, testInfo, use),
    );
  },
});
export { expect };

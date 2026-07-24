import type { Browser } from "@playwright/test";
import { test, expect } from "../../../../src/fixtures/web";
import { urls, storageState } from "../../../../src/config";
import { capabilities } from "../../../../src/capabilities";
import {
  PAID_TIERS,
  TIER_EXPECTATIONS,
  type PaidTier,
} from "../../../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./tariff-session.meta";

annotateScenario(test, meta);

/**
 * Поднимает отдельный browser-контекст на предсеянной storageState тарифа и
 * проверяет, что сессия реально авторизована (не гость) и план соответствует
 * заявленному тарифу. Это ЯВНАЯ проверка самой авторизации — тот же контекст,
 * что использует global-setup для установки тарифной сессии (см.
 * setupTierSession), но здесь она — предмет проверки, а не предпосылка.
 *
 * @param browser Воркерный фикстура Playwright `browser`.
 * @param tier Платный тариф, чью сессию проверяем.
 */
async function assertTierSession(
  browser: Browser,
  tier: PaidTier,
): Promise<void> {
  const context = await browser.newContext({
    storageState: storageState.tiers[tier],
  });
  try {
    const page = await context.newPage();

    // (а) сессия резолвится в реального (не гостевого) пользователя.
    const meBase = urls.api.replace("/api/v1", "/private/api/v1");
    const meRes = await page.request.get(`${meBase}/users/me`, {
      headers: { Origin: urls.web },
    });
    expect(
      meRes.ok(),
      `[${tier}] GET /users/me → ${meRes.status()}`,
    ).toBeTruthy();
    const me = (await meRes.json()) as { role?: string };
    expect(
      me.role,
      `[${tier}] тарифная сессия не должна резолвиться в гостя`,
    ).not.toBe("guest");

    // (б) план соответствует заявленному тарифу.
    const subRes = await page.request.get(
      `${urls.api}/payments/user/subscription`,
      { headers: { Origin: urls.web } },
    );
    expect(
      subRes.ok(),
      `[${tier}] GET /payments/user/subscription → ${subRes.status()}`,
    ).toBeTruthy();
    const sub = (await subRes.json()) as { plan?: string };
    expect(
      sub.plan,
      `[${tier}] аккаунт должен быть выставлен на план ${TIER_EXPECTATIONS[tier].plan}`,
    ).toBe(TIER_EXPECTATIONS[tier].plan);
  } finally {
    await context.close();
  }
}

test.describe("web · auth-methods · авторизация тарифной сессии", () => {
  for (const tier of PAID_TIERS) {
    test(`тариф ${tier}: сессия поднята и план верный`, async ({ browser }) => {
      test.skip(
        !capabilities().tiers[tier],
        `нет предсеянной сессии тарифа ${tier} — см. QA_GUIDE.md / capabilities.json global-setup`,
      );
      await assertTierSession(browser, tier);
    });
  }
});

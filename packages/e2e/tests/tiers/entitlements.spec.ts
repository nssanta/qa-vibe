import { test, expect, requireTier, projectTier } from "../../src/fixtures/web";
import { urls } from "../../src/config";
import { TIER_EXPECTATIONS } from "../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./entitlements.meta";

annotateScenario(test, meta);

/**
 * API-проверки тарифа. Дешёвые, детерминированные, ничего не тратят: они
 * подтверждают, что предсеянный аккаунт реально на заявленном тарифе — это
 * предпосылка, на которую опирается UI-гейтинг (`gating.spec.ts`). Гоняются
 * при каждом прогоне (не нужен --allow-spend/requireSpendAllowed).
 */
test.describe("tiers · entitlements (API)", () => {
  test.beforeEach(() => requireTier());

  test("предсеянный аккаунт отдаёт ожидаемый план", async ({ page }) => {
    const tier = projectTier();
    const res = await page.request.get(
      `${urls.api}/payments/user/subscription`,
      {
        headers: { Origin: urls.web },
      },
    );
    expect(
      res.ok(),
      `GET /payments/user/subscription → ${res.status()}`,
    ).toBeTruthy();
    const sub = (await res.json()) as { plan?: string; status?: string };
    expect(
      sub.plan,
      `аккаунт тарифа ${tier} должен быть выставлен на план ${tier} (см. QA_GUIDE.md/сидинг в global-setup)`,
    ).toBe(TIER_EXPECTATIONS[tier].plan);
  });

  test("сессия резолвится в реального (не гостевого) пользователя", async ({
    page,
  }) => {
    const meBase = urls.api.replace("/api/v1", "/private/api/v1");
    const res = await page.request.get(`${meBase}/users/me`, {
      headers: { Origin: urls.web },
    });
    expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
    const me = (await res.json()) as { role?: string };
    expect(me.role, "тарифная сессия не должна быть гостевой").not.toBe(
      "guest",
    );
  });
});

import { test, expect } from "../../src/fixtures/telegram";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./smoke.meta";

annotateScenario(test, meta);

test.describe("telegram · mini app boot @smoke", () => {
  // @quarantine: telegram.maracuya.dev нестабильно редиректит на t.me под нагрузкой
  // (3 флака за 2026-07-17); вернуть после стабилизации стенда.
  test("boots inside a Telegram context instead of redirecting to the bot @quarantine", async ({
    page,
    tma,
  }) => {
    await tma.goto("/telegram");
    // The app must NOT bounce to t.me/<bot> when launch params are present.
    await page.waitForTimeout(4000);
    const url = new URL(page.url());
    expect(
      url.host,
      "must stay on the mini app, not redirect to Telegram",
    ).toBe("telegram.maracuya.ru");
    expect(url.pathname).toBe("/telegram");

    // React actually mounted.
    await expect(page.locator("#root")).not.toBeEmpty();
  });

  test("initiates the mini-app auth exchange against the live gateway", async ({
    page,
    tma,
  }) => {
    const authResponse = page.waitForResponse(
      (r) =>
        r.url().includes("/users/miniapp/auth") &&
        r.request().method() === "POST",
      { timeout: 20_000 },
    );
    await tma.goto("/telegram");

    const res = await authResponse;
    // Live gateway is reached; it rejects the fabricated (unsigned) launch data.
    expect([400, 401, 403]).toContain(res.status());
  });

  test("does not reach the authenticated chat screen with invalid launch data", async ({
    page,
    tma,
  }) => {
    await tma.goto("/telegram");
    await page.waitForTimeout(5000);
    // No valid session → the guarded /chat route is never entered.
    expect(new URL(page.url()).pathname).not.toBe("/chat");
    // And no chat composer is present.
    await expect(page.getByPlaceholder(/Помаракуем|Ask Maracuy/)).toHaveCount(
      0,
    );
  });
});

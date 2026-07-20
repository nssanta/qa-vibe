import { test, expect } from "../../src/fixtures/web";
import { WebApp, SOCIAL_PROVIDERS } from "../../src/selectors/web";
import { auth } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./login.meta";

annotateScenario(test, meta);

test.describe("web · login page", () => {
  test("renders the full auth surface", async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await expect(app.loginTitle()).toBeVisible();
    await expect(app.identifierInput()).toBeVisible();
    await expect(app.continueButton()).toBeVisible();

    for (const provider of SOCIAL_PROVIDERS) {
      await expect(
        app.socialButton(provider),
        `social button "${provider}"`,
      ).toBeVisible();
    }

    await expect(
      page
        .getByRole("link", { name: /terms|условия/i })
        .or(page.locator('a[href="/terms"]')),
    ).toBeVisible();
    await expect(page.locator('a[href="/privacy"]')).toBeVisible();
  });

  test("empty submit does not advance to the code step", async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await app.continueButton().click();
    // Still on the identifier step — no OTP "Назад" control appears.
    await expect(app.identifierInput()).toBeVisible();
    await expect(app.otpStep()).toHaveCount(0);
  });

  test("valid email advances to the verification-code step", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.gotoLogin();

    await app.identifierInput().fill(auth.userEmail);
    await app.continueButton().click();

    // POST /users/login/code succeeds → the 6-digit code step (with a "Назад" control) mounts.
    await expect(app.otpStep()).toBeVisible({ timeout: 15_000 });
  });
});

import { test, expect } from "../../src/fixtures/web";
import { WebApp } from "../../src/selectors/web";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./navigation.meta";

annotateScenario(test, meta);

test.describe("web · public routes & navigation", () => {
  test("root redirects to /chat", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/chat/);
  });

  for (const path of ["/terms", "/privacy", "/rules"]) {
    test(`${path} renders content`, async ({ page }) => {
      const app = new WebApp(page);
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await app.acceptCookies();
      // A legal page has real prose — assert a substantial amount of visible text.
      await expect
        .poll(
          async () => (await page.locator("body").innerText()).trim().length,
          { timeout: 15_000 },
        )
        .toBeGreaterThan(200);
    });
  }

  test("unknown route shows the not-found page", async ({ page }) => {
    const app = new WebApp(page);
    await page.goto("/definitely-not-a-real-route-xyz", {
      waitUntil: "domcontentloaded",
    });
    await app.acceptCookies();
    // NotFound renders something other than the chat composer.
    await expect(app.composer()).toHaveCount(0);
    await expect(page.locator("body")).not.toBeEmpty();
  });
});

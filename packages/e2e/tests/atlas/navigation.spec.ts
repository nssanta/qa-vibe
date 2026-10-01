import { test, expect } from "../../src/fixtures/web";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./navigation.meta";

annotateScenario(test, meta);

test("details link and browser Back preserve navigation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Product details" }).click();
  await expect(page).toHaveURL(/\/details$/);
  await expect(
    page.getByRole("heading", { name: "Demo product details" }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your name")).toBeVisible();
});

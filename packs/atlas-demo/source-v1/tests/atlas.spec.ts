import { test, expect } from "@qa/e2e/fixtures";

// Original synthetic acceptance tests for scripts/platform-fixture.mjs.
test("Atlas landing page is ready", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Atlas Store" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Ready to test");
  await expect(page.getByLabel("Your name")).toBeEditable();
});

test("Demo order survives a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your name").fill("Demo Tester");
  await page.getByRole("button", { name: "Create demo order" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Order ready for Demo Tester",
  );
  await page.reload();
  await expect(page.getByRole("status")).toHaveText(
    "Order ready for Demo Tester",
  );
});

test("Details navigation returns to the store", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Product details" }).click();
  await expect(page).toHaveURL(/\/details$/);
  await expect(
    page.getByRole("heading", { name: "Demo product details" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to store" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "Atlas Store" }),
  ).toBeVisible();
});

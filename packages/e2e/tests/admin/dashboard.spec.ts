import { test, expect, requireAdminAuth } from "../../src/fixtures/admin";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./dashboard.meta";

annotateScenario(test, meta);

test.describe("admin · access control", () => {
  test("unauthenticated dashboard access bounces to /login", async ({
    page,
  }) => {
    await page.goto("/dashboard/users", { waitUntil: "domcontentloaded" });
    // DashboardLayout's /admin/me check fails → hard redirect to /login.
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Войти" })).toBeVisible();
  });
});

test.describe("admin · authenticated dashboard", () => {
  test.beforeEach(() => requireAdminAuth());

  test("dashboard loads with the users navigation entry", async ({ page }) => {
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(
      page.getByRole("button", { name: "Пользователи" }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("users list is reachable and searchable", async ({ page }) => {
    await page.goto("/dashboard/users", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/dashboard\/users/);
    await expect(page.getByPlaceholder("Поиск")).toBeVisible({
      timeout: 15_000,
    });
  });
});

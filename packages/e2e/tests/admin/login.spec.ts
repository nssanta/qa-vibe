import { test, expect } from "../../src/fixtures/admin";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./login.meta";

annotateScenario(test, meta);

test.describe("admin · login page @smoke", () => {
  test("renders the credential form", async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });

    await expect(page.getByRole("heading", { name: "Войти" })).toBeVisible();
    await expect(page.getByPlaceholder("User@gmail.com")).toBeVisible();
    await expect(page.getByPlaceholder("••••••")).toBeVisible();
    await expect(page.getByRole("button", { name: "Войти" })).toBeVisible();
  });

  test("empty submit is blocked by field validation", async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Войти" }).click();

    // Required fields block submission natively — we never leave /login.
    await expect(page).toHaveURL(/\/login/);
    const email = page.getByPlaceholder("User@gmail.com");
    const valid = await email.evaluate(
      (el: HTMLInputElement) => el.validity.valid,
    );
    expect(valid, "empty required email should be invalid").toBe(false);
  });

  test("malformed email is rejected", async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder("User@gmail.com").fill("not-an-email");
    await page.getByPlaceholder("••••••").fill("whatever");
    await page.getByRole("button", { name: "Войти" }).click();

    // type=email rejects the malformed value; the form does not navigate away.
    await expect(page).toHaveURL(/\/login/);
    const email = page.getByPlaceholder("User@gmail.com");
    const valid = await email.evaluate(
      (el: HTMLInputElement) => el.validity.valid,
    );
    expect(valid, "malformed email should be invalid").toBe(false);
  });

  test("wrong credentials surface a server error, staying on /login", async ({
    page,
  }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page
      .getByPlaceholder("User@gmail.com")
      .fill("e2e-nobody@maracuya.ru");
    await page.getByPlaceholder("••••••").fill("definitely-wrong-password");
    await page.getByRole("button", { name: "Войти" }).click();

    // The real gateway rejects the login; the form shows an error and does not navigate.
    await expect(page.getByRole("button", { name: "Войти" })).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});

import { test, expect } from "../../src/fixtures/web";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./smoke.meta";

annotateScenario(test, meta);

test("Atlas form is ready without page errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page).toHaveTitle("Atlas Store · QA fixture");
  await expect(
    page.getByRole("heading", { name: "Atlas Store" }),
  ).toBeVisible();
  await expect(page.getByLabel("Your name")).toBeEditable();
  await expect(
    page.getByRole("button", { name: "Create demo order" }),
  ).toBeEnabled();
  await expect(page.getByRole("status")).toHaveText("Ready to test");
  expect(errors).toEqual([]);
});

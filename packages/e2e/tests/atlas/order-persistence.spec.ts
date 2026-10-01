import { test, expect } from "../../src/fixtures/web";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./order-persistence.meta";

annotateScenario(test, meta);

test("demo order survives reload", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your name").fill("Demo tester");
  await page.getByRole("button", { name: "Create demo order" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Order ready for Demo tester",
  );
  await page.reload();
  await expect(page.getByRole("status")).toHaveText(
    "Order ready for Demo tester",
  );
});

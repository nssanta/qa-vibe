import { test, expect } from "../../src/fixtures/web";
import { WebApp } from "../../src/selectors/web";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./smoke.meta";

annotateScenario(test, meta);

test.describe("web · smoke @smoke", () => {
  test("guest lands on /chat with an interactive composer", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.gotoChat();

    await expect(page).toHaveTitle(/maracuya/i);
    expect(new URL(page.url()).pathname).toBe("/chat");
    await app.waitForChatReady();
  });

  test("core chat controls are present and enabled", async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    await expect(app.newChatButton()).toBeVisible();
    await expect(app.settingsButton()).toBeVisible();
    await expect(app.sidebarTab("Чаты")).toBeVisible();
    await expect(app.sidebarTab("Агенты")).toBeVisible();
    await expect(app.sidebarTab("Папки")).toBeVisible();
    await expect(app.sendButton()).toBeVisible();
    await expect(app.modelToggle()).toBeEnabled();
  });

  test("no uncaught page errors during load", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    expect(errors, `page errors:\n${errors.join("\n")}`).toEqual([]);
  });
});

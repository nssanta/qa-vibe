import { test, expect, requireUserAuth } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { urls } from "../../../src/config";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./authed-chat.meta";

annotateScenario(test, meta);

test.describe("web · authenticated user", () => {
  test.beforeEach(() => requireUserAuth());

  test("session resolves to a non-guest user", async ({ page }) => {
    // Гейтвей резолвит ИМЯ session-куки по Origin (chat.* → maracuya_chat_session,
    // без Origin — дефолтное maracuya_session), поэтому шлём Origin как веб-клиент.
    const res = await page.request.get(
      `${urls.api.replace("/api/v1", "/private/api/v1")}/users/me`,
      { headers: { Origin: urls.web } },
    );
    expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
    const me = (await res.json()) as { role?: string };
    expect(me.role, "authenticated session should not be a guest").not.toBe(
      "guest",
    );
  });

  test("logged-in chat hides the guest login CTA", async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    await expect(app.loginCta()).toHaveCount(0);
  });

  test("settings tab opens for an authenticated user", async ({ page }) => {
    const app = new WebApp(page);
    await page.goto("/chat?tab=settings", { waitUntil: "domcontentloaded" });
    await app.acceptCookies();
    await expect(page).toHaveURL(/tab=settings/);
    await expect(page.locator("body")).not.toBeEmpty();
  });
});

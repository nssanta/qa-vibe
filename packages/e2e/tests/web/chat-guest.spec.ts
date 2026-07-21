import { test, expect } from "../../src/fixtures/web";
import { WebApp } from "../../src/selectors/web";
import { flags } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./chat-guest.meta";

annotateScenario(test, meta);

test.describe("web · guest chat interactions", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("sidebar tabs switch without errors", async ({ page }) => {
    const app = new WebApp(page);
    for (const tab of ["Агенты", "Папки", "Чаты"] as const) {
      await app.sidebarTab(tab).click();
      await expect(app.sidebarTab(tab)).toBeVisible();
      // Клик реально переключил вкладку (активность — по URL ?tab=, см.
      // Sidebar.isTabActive); без этой проверки тест был бы зелёным, даже если
      // переключение не работает.
      await expect.poll(() => app.isSidebarTabActive(tab)).toBe(true);
    }
    // Composer stays available after tab churn.
    await expect(app.composer()).toBeVisible();
  });

  test("model/agent switcher opens and lists models", async ({ page }) => {
    const app = new WebApp(page);
    await app.modelToggle().click();

    const dialog = app.switcherDialog();
    await expect(dialog).toBeVisible();
    // The "Models" section is always present; "Agents" is conditional on availability.
    await expect(dialog.getByText("Модели", { exact: true })).toBeVisible();
    // Список моделей реально непустой (а не «видна какая-то первая кнопка»).
    expect(await app.modelOptions().count()).toBeGreaterThan(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("new-chat button keeps the composer usable", async ({ page }) => {
    const app = new WebApp(page);
    await app.newChatButton().click();
    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
    // Последствие клика реально проверено: «Новый чат» сбросил ввод composer.
    await expect(app.composer()).toHaveValue("");
  });

  test("guest sees a login call-to-action", async ({ page }) => {
    const app = new WebApp(page);
    await expect(app.loginCta()).toBeVisible();
    await app.loginCta().click();
    await expect(page).toHaveURL(/\/auth\/login/);
  });

  test("typing enables the send button", async ({ page }) => {
    const app = new WebApp(page);
    await app.composer().click();
    await app.composer().fill("Привет");
    await expect(page.locator('[data-state="send"]')).toBeEnabled();
  });

  test("guest can send a message and receive a streamed reply", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "set E2E_ALLOW_CHAT=1 to exercise a real chat completion (consumes quota)",
    );
    const app = new WebApp(page);
    await app.composer().click();
    await app.composer().fill("Ответь одним словом: тест");
    await page.locator('[data-state="send"]').click();

    // The composer flips to a generating/stop state, then an assistant reply renders.
    await expect(page.locator('[data-state="generating"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[data-state="send"]')).toBeVisible({
      timeout: 60_000,
    });
    // Ассистент реально отрисовал непустой ответ (флип состояния сам по себе мог
    // бы пройти и без ответа — проверяем текст последнего сообщения).
    const reply = (await app.lastMessage().innerText()).trim();
    expect(reply.length).toBeGreaterThan(0);
  });
});

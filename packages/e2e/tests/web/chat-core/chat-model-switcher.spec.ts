import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./chat-model-switcher.meta";

annotateScenario(test, meta);

test.describe("web · chat-core · переключатель модели/агента", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("диалог открывается, содержит модели и закрывается по Escape", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.modelToggle().click();

    const dialog = app.switcherDialog();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Модели", { exact: true })).toBeVisible();

    const optionCount = await app.modelOptions().count();
    expect(optionCount, "model list should not be empty").toBeGreaterThan(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("текущая модель из тоггла присутствует среди опций списка", async ({
    page,
  }) => {
    const app = new WebApp(page);
    const currentLabel = (await app.modelToggle().innerText()).trim();
    expect(currentLabel.length).toBeGreaterThan(0);

    await app.modelToggle().click();
    await expect(app.switcherDialog()).toBeVisible();

    await expect(app.modelOption(currentLabel).first()).toBeVisible();
  });

  test("выбор модели гостем открывает модалку входа вместо переключения", async ({
    page,
  }) => {
    // Реальное поведение (ChatAgentSwitcher.handleSelectBot): для гостя
    // `useGuestGuard().guard()` срабатывает раньше любой логики выбора и
    // открывает модалку входа («Войдите») — сама модель не меняется.
    const app = new WebApp(page);
    const originalLabel = (await app.modelToggle().innerText()).trim();

    await app.modelToggle().click();
    await expect(app.switcherDialog()).toBeVisible();

    // Ищем первую опцию списка, чья подпись отличается от текущей модели.
    const options = app.modelOptions();
    const total = await options.count();
    let clicked = false;
    for (let i = 0; i < total; i += 1) {
      const label = (await options.nth(i).innerText()).trim();
      if (label && label !== originalLabel) {
        await options.nth(i).click();
        clicked = true;
        break;
      }
    }
    test.skip(
      !clicked,
      "у гостя доступна только одна модель — переключать не на что",
    );

    const authModalTitle = page.getByText("Войдите", { exact: true });
    await expect(authModalTitle).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Отмена" }).click();
    await expect(authModalTitle).toBeHidden();

    // Модель осталась прежней — переключение действительно не произошло.
    await expect(app.modelToggle()).toHaveText(originalLabel);
  });
});

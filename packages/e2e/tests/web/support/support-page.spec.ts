import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./support-page.meta";

annotateScenario(test, meta);

test.describe("web · страница поддержки", () => {
  test("открывается кликом из настроек и напрямую по URL", async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();

    await app.settingsButton().click();
    // Клик по «Настройки» из чата ведёт на голый /settings (без query section=) —
    // конкретную секцию задаёт клик по пункту левой навигации ниже.
    await expect(page).toHaveURL(/\/settings/);

    await app.settingsNavItem("Поддержка и контакты").click();
    await expect(page).toHaveURL(/\/settings\?section=support/);
    for (const channel of ["Telegram", "Whatsapp", "Email"] as const) {
      await expect(app.supportContactButton(channel)).toBeVisible();
    }

    // Прямая навигация по URL (без предварительного захода в чат/настройки) тоже работает.
    await app.gotoSupportSettings();
    await expect(page).toHaveURL(/\/settings\?section=support/);
  });

  test("реквизиты юрлица и три вида поддержки видны и кликабельны", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.gotoSupportSettings();

    // Реквизиты юрлица (см. Support.tsx LEGAL_INFO).
    await expect(page.getByText("ООО «Кениг Евро Ассистанс»")).toBeVisible();
    await expect(page.getByText("3905056291", { exact: true })).toBeVisible(); // ИНН
    await expect(page.getByText("Kea@maracuya.ru")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Копировать" }).first(),
    ).toBeVisible();

    // Три вида поддержки — все видны и кликабельны (не disabled).
    for (const channel of ["Telegram", "Whatsapp", "Email"] as const) {
      const button = app.supportContactButton(channel);
      await expect(button, `кнопка поддержки «${channel}»`).toBeVisible();
      await expect(button).toBeEnabled();
    }
  });

  test("Telegram и Whatsapp открывают внешнюю ссылку в новой вкладке", async ({
    page,
    context,
  }) => {
    const app = new WebApp(page);
    await app.gotoSupportSettings();

    const [tgPopup] = await Promise.all([
      context.waitForEvent("page"),
      app.supportContactButton("Telegram").click(),
    ]);
    await expect.poll(() => tgPopup.url()).toMatch(/^https:\/\/t\.me\//);
    await tgPopup.close();

    const [waPopup] = await Promise.all([
      context.waitForEvent("page"),
      app.supportContactButton("Whatsapp").click(),
    ]);
    // wa.me редиректит на api.whatsapp.com/send/... — допускаем оба домена.
    await expect
      .poll(() => waPopup.url())
      .toMatch(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//);
    await waPopup.close();
  });

  test("Email не уводит со страницы поддержки в текущей вкладке", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.gotoSupportSettings();

    // window.location.href = "mailto:..." не является реальной навигацией —
    // браузер передаёт её внешнему почтовому клиенту, страница остаётся на месте.
    await app.supportContactButton("Email").click();
    await expect(page).toHaveURL(/\/settings\?section=support/);
    await expect(app.supportContactButton("Email")).toBeVisible();
  });
});

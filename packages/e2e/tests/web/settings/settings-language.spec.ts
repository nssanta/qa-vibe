import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./settings-language.meta";

annotateScenario(test, meta);

/**
 * Раздел «Настройки → Язык» доступен гостю без логина. Язык интерфейса
 * хранится не только в localStorage контекста, но и на самом гостевом
 * аккаунте (поле языка на бэкенде синхронизируется при выборе) — поэтому
 * каждый тест явно выбирает нужный язык перед проверкой, не полагаясь на
 * то, в каком состоянии его мог оставить предыдущий прогон, а `afterEach`
 * гарантированно возвращает интерфейс на русский, чтобы не «утекать» в
 * остальные тесты/QA-сессии, использующие тот же гостевой аккаунт.
 */
test.describe("web · guest settings · language switch", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoSettings();
    await expect(app.settingsTab("language")).toBeVisible({ timeout: 20_000 });
    await app.settingsTab("language").click();
  });

  test.afterEach(async ({ page }) => {
    const app = new WebApp(page);
    const ru = app.languageOption("Русский");
    if (await ru.isVisible().catch(() => false)) {
      await ru.click().catch(() => {});
    }
  });

  test("выбор «Русский» показывает русский интерфейс настроек", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.languageOption("Русский").click();

    await expect(
      page.getByRole("heading", { name: "Настройки" }),
    ).toBeVisible();
    await expect(app.settingsTab("appearance")).toHaveText("Персонализация");
    await expect(
      page.getByRole("button", { name: "Войти" }).first(),
    ).toBeVisible();
  });

  test("выбор «English» показывает английский интерфейс настроек", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.languageOption("English").click();

    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(app.settingsTab("appearance")).toHaveText("Appearance");
    await expect(
      page.getByRole("button", { name: "Sign in" }).first(),
    ).toBeVisible();
  });

  test("переключение языка RU↔EN происходит мгновенно, без перезагрузки страницы", async ({
    page,
  }) => {
    const app = new WebApp(page);
    const urlBefore = page.url();

    await app.languageOption("English").click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(page.url()).toBe(urlBefore);

    await app.languageOption("Русский").click();
    await expect(
      page.getByRole("heading", { name: "Настройки" }),
    ).toBeVisible();
    expect(page.url()).toBe(urlBefore);
  });
});

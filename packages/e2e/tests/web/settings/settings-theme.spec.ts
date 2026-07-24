import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./settings-theme.meta";

annotateScenario(test, meta);

/**
 * Раздел «Настройки → Персонализация» доступен гостю без логина. В отличие от
 * языка, тема хранится только в localStorage контекста (`theme-mode`) и не
 * персистится на аккаунте гостя на бэкенде — риска «утечки» между
 * тестами/QA-сессиями через общий гостевой аккаунт нет. Тем не менее каждый
 * тест явно устанавливает исходную тему перед проверкой, не полагаясь на то,
 * в каком состоянии её мог оставить предыдущий прогон.
 */
test.describe("web · guest settings · theme switch", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoSettings();
    await expect(app.settingsTab("appearance")).toBeVisible({
      timeout: 20_000,
    });
    await app.settingsTab("appearance").click();
    await expect(app.themeButton("dark")).toBeVisible();
  });

  test("переключение на тёмную тему меняет data-theme/класс <html>", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.themeButton("dark").click();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBe(
      "night",
    );
  });

  test("переключение на светлую тему возвращает светлую схему", async ({
    page,
  }) => {
    const app = new WebApp(page);
    // Сначала гарантированно уходим в тёмную, чтобы проверка переключения на
    // светлую была содержательной независимо от исходного состояния гостя.
    await app.themeButton("dark").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "night");

    await app.themeButton("light").click();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBe(
      "light",
    );
  });

  test("выбранная тема сохраняется после перезагрузки страницы", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.themeButton("dark").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "night");

    await page.reload({ waitUntil: "domcontentloaded" });

    await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBe(
      "night",
    );

    // Возвращаем светлую тему для чистоты состояния гостя после теста.
    await expect(app.themeButton("light")).toBeVisible();
    await app.themeButton("light").click();
  });
});

import { test, expect } from "../../src/fixtures/admin";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./admin-login-flow.meta";

annotateScenario(test, meta);

// Реальные креды QA-admin-аккаунта — ТОЛЬКО из env, без дефолтов (секреты).
// Это отдельная пара от E2E_ADMIN_TOKEN: тот сеет refresh-токен напрямую в
// sessionStorage (см. src/fixtures/admin.ts) и не проходит через форму входа,
// а этот сценарий обязан пройти именно форму.
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL?.trim() || "";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD?.trim() || "";

test.describe("admin · полный вход через форму", () => {
  test.beforeEach(() => {
    test.skip(
      !ADMIN_EMAIL || !ADMIN_PASSWORD,
      "нет E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD — полный вход админа через форму скипается (см. .env.example)",
    );
  });

  test("реальные учётные данные проводят через форму в дашборд", async ({
    browser,
  }) => {
    // Отдельный чистый контекст: НЕ используем page фикстуры admin — та сеет
    // adminRefreshToken из E2E_ADMIN_TOKEN (если он задан), а этот сценарий
    // обязан пройти именно через форму логина, а не через инъекцию токена.
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto("/login", { waitUntil: "domcontentloaded" });

      await page.getByPlaceholder("User@gmail.com").fill(ADMIN_EMAIL);
      await page.getByPlaceholder("••••••").fill(ADMIN_PASSWORD);
      await page.getByRole("button", { name: "Войти" }).click();

      // Реальный гейтвей аутентифицирует, приложение уводит с /login в дашборд.
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
      await expect(
        page.getByRole("button", { name: "Пользователи" }),
      ).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});

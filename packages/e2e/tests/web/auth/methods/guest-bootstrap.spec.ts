/**
 * Гостевой бутстрап: POST /users/guest реально поднимает анонимную сессию, а не
 * просто открывает страницу.
 *
 * Файл лежит в auth/methods/ (по заданию), но НЕ использует фикстуру `page`
 * проекта web-auth напрямую: у web-auth своя storageState (авторизованная сессия
 * или пустой фолбэк) — не гостевая, а playwright.config.ts (WEB_TEST_IGNORE =
 * ["**\/auth/**"]) в принципе исключает всё под auth/** из проекта web-guest.
 * Поэтому, чтобы проверка гостевого бутстрапа была осмысленной и детерминированной
 * независимо от того, под каким web-проектом фактически исполняется этот файл,
 * поднимаем гостя явно — в отдельном «холодном» browser-контексте без
 * storageState (тот же приём, что в auth/misc/wrong-password.spec.ts).
 */
import { test, expect } from "../../../../src/fixtures/web";
import { capabilities } from "../../../../src/capabilities";
import { bootstrapGuest } from "../../../../src/auth/gateway";
import { urls } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./guest-bootstrap.meta";

annotateScenario(test, meta);

/** GET /users/me через гейтвей с Origin веб-клиента — резолвит роль сессии. */
async function fetchSessionRole(
  page: import("@playwright/test").Page,
): Promise<string | undefined> {
  const meBase = urls.api.replace("/api/v1", "/private/api/v1");
  const res = await page.request.get(`${meBase}/users/me`, {
    headers: { Origin: urls.web },
  });
  expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
  const me = (await res.json()) as { role?: string };
  return me.role;
}

test.describe("web · auth-methods · гостевой бутстрап", () => {
  test.beforeEach(() => {
    test.skip(
      !capabilities().guestOk,
      "гостевая сессия не поднялась при global-setup (gateway/Redis недоступны)",
    );
  });

  test("POST /users/guest поднимает реальную гостевую сессию (роль guest, /chat интерактивен)", async ({
    browser,
  }) => {
    const guest = await bootstrapGuest();
    expect(
      guest.cookies.length,
      "bootstrapGuest() не вернул ни одной session-cookie",
    ).toBeGreaterThan(0);

    // Отдельный «холодный» контекст: используем ТОЛЬКО что поднятую гостевую
    // сессию, а не storageState объемлющего playwright-проекта (см. докстринг файла).
    const context = await browser.newContext();
    try {
      await context.addCookies(guest.cookies);
      const page = await context.newPage();

      // Признак №1 (надёжный, API): свежая сессия резолвится гейтвеем как guest.
      expect(await fetchSessionRole(page)).toBe("guest");

      // Признак №2 (UI): /chat открывается, композер интерактивен, виден
      // гостевой CTA «Войти» — не просто «страница открылась».
      const chat = new ChatPage(page);
      await chat.open();
      await chat.waitReady();
      await expect(chat.composer.input()).toBeEditable();
      await expect(chat.loginCta()).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

import { test, expect } from "../../src/fixtures/web";
import { capabilities } from "../../src/capabilities";
import { urls } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./guest-limits.meta";

annotateScenario(test, meta);

/**
 * Гостевые запреты действий на уровне API (детерминированно, без UI-флейка).
 * Гостевая политика (api-gateway guest_policy.go) работает мидлварой ДО
 * роутинга — запрещённое действие получает 403 GUEST_FORBIDDEN независимо от
 * тела запроса. Гость по умолчанию может только читать каталог и вести свой
 * единственный диалог.
 */
test.describe("web · гостевые запреты", () => {
  test.beforeEach(() => {
    test.skip(
      !capabilities().guestOk,
      "гостевая сессия не поднялась (gateway/Redis недоступны)",
    );
  });

  test("сессия — гостевая", async ({ page }) => {
    const meBase = urls.api.replace("/api/v1", "/private/api/v1");
    const res = await page.request.get(`${meBase}/users/me`, {
      headers: { Origin: urls.web },
    });
    expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
    const me = (await res.json()) as { role?: string };
    expect(me.role).toBe("guest");
  });

  test("не может загружать файлы", async ({ page }) => {
    const res = await page.request.post(`${urls.api}/files/upload/bulk`, {
      headers: { Origin: urls.web },
      data: {},
    });
    expect(res.status(), "загрузка файла гостем должна быть запрещена").toBe(
      403,
    );
    expect(await res.text()).toContain("GUEST_FORBIDDEN");
  });

  test("не может создать агента", async ({ page }) => {
    const res = await page.request.post(`${urls.api}/bots/create`, {
      headers: { Origin: urls.web },
      data: { name: "e2e-guest" },
    });
    expect(res.status(), "создание агента гостем должно быть запрещено").toBe(
      403,
    );
    expect(await res.text()).toContain("GUEST_FORBIDDEN");
  });
});

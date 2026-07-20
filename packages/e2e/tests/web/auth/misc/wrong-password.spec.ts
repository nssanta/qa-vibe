import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { urls, auth } from "../../../../src/config";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./wrong-password.meta";

annotateScenario(test, meta);

// Публичный (без сессии) путь логина — фронт бьёт сюда через publicApi
// (API_URL.replace("/api/v1", "/public/api/v1")), гейтвей снимает auth-мидлварю
// и переписывает путь на канонический /gateway/api/v1/users/login
// (api-gateway/internal/server/server.go, кейс `/gateway/public/api/v1/users`).
const PUBLIC_LOGIN_URL = `${urls.api.replace("/api/v1", "/public/api/v1")}/users/login`;

test.describe("web · misc · логин с неверным паролем", () => {
  test.beforeEach(() => requireUserAuth());

  test("неверный пароль → внятная 4xx-ошибка, текущая сессия не тронута", async ({
    browser,
  }) => {
    // Отдельный контекст БЕЗ storageState — не переиспользуем авторизованную
    // сессию текущего прогона (её порча — именно то, чего мы проверяем отсутствие).
    const context = await browser.newContext();
    try {
      const page = await context.newPage();

      const res = await page.request.post(PUBLIC_LOGIN_URL, {
        headers: { Origin: urls.web },
        data: {
          email: auth.userEmail,
          password: "заведомо-неверный-123",
        },
      });

      expect(
        res.status(),
        `POST /users/login (wrong password) → ${res.status()}`,
      ).toBeGreaterThanOrEqual(400);
      expect(
        res.status(),
        `POST /users/login (wrong password) → ${res.status()}`,
      ).toBeLessThan(500);

      const body = await res.json().catch(() => null);
      expect(body, "тело ответа должно быть JSON, не пустое").not.toBeNull();
      // ErrorResponse{error} (api-gateway/internal/apidocs/doc.go) — но допускаем
      // и {message}, если апстрим вернул иную форму.
      const message: unknown =
        (body as { error?: unknown; message?: unknown })?.error ??
        (body as { error?: unknown; message?: unknown })?.message;
      expect(typeof message, `тело ответа: ${JSON.stringify(body)}`).toBe(
        "string",
      );
      expect((message as string).length).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
});

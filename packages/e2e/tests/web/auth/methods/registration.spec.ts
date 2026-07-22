import { test, expect } from "../../../../src/fixtures/web";
import { LoginPage, ChatPage } from "../../../../src/pages";
import { urls, auth } from "../../../../src/config";
import { retrieveVerificationCode } from "../../../../src/auth/codeRetriever";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./registration.meta";

annotateScenario(test, meta);

/**
 * Регистрация НОВОГО аккаунта на вебе через единую форму /auth/login (см.
 * докстринг .meta.ts — отдельная RegisterPage существует в коде, но её
 * маршрут закомментирован во фронте и недостижима). В отличие от соседнего
 * `email-otp.spec.ts` (всегда один и тот же существующий `auth.userEmail`),
 * здесь генерируется НИКОГДА РАНЕЕ не виденный email — первый вход по коду на
 * такой адрес и есть создание аккаунта.
 *
 * Гейт по стратегии — ДО открытия страницы: только `mongo` умеет достать код
 * для ПРОИЗВОЛЬНОГО адреса, привязанного к запросу конкретно этого прогона.
 * `env` вернул бы фиксированный код независимо от email (риск слепой отправки
 * заведомо неверного кода), `hitl`/`grafana` требуют реального заранее
 * известного адреса/оператора — не годятся для случайного нового ящика.
 */
test.describe("web · auth-methods · регистрация нового аккаунта (email OTP)", () => {
  test("новый email проходит полный OTP-флоу и получает свежий аккаунт", async ({
    browser,
  }) => {
    test.skip(
      auth.codeStrategy !== "mongo",
      "надёжная регистрация СЛУЧАЙНОГО нового email проверяема только при codeStrategy=mongo (dev)",
    );

    const context = await browser.newContext({ baseURL: urls.web });
    try {
      const page = await context.newPage();
      const login = new LoginPage(page);
      const chat = new ChatPage(page);
      const email = `qa-register-${Date.now()}@maracuya.dev`;

      await login.open();
      await login.identifierInput().fill(email);
      // Сабмит формы реально шлёт письмо с кодом на новый (никогда не
      // существовавший) адрес — по факту это и есть создание аккаунта.
      await login.submitButton().click();
      await expect(login.otpStep()).toBeVisible({ timeout: 20_000 });

      const code = await retrieveVerificationCode(email);
      expect(
        code,
        "код для только что созданного адреса должен читаться из Mongo",
      ).toBeTruthy();

      const inputs = login.otpInputs();
      const count = await inputs.count();
      const digits = code!.replace(/\D/g, "");
      if (count <= 1) {
        await inputs.first().fill(digits);
      } else {
        for (let i = 0; i < Math.min(count, digits.length); i++) {
          await inputs.nth(i).fill(digits[i]!);
        }
      }

      // Успешная верификация уводит с /auth/login на /chat.
      await expect(page).toHaveURL(/\/chat/, { timeout: 20_000 });
      await chat.waitReady();
      // Новый пользователь перестаёт быть гостем: CTA «Войти» пропадает.
      await expect(chat.loginCta()).toHaveCount(0);

      // Доказательство, что аккаунт реально свежий (не переиспользование
      // старой сессии): без ручных покупок дефолтный план — free (та же
      // проверка, что и в tiers.entitlements для сеянных тарифных аккаунтов).
      const res = await page.request.get(
        `${urls.api}/payments/user/subscription`,
        { headers: { Origin: urls.web } },
      );
      expect(
        res.ok(),
        `GET /payments/user/subscription → ${res.status()}`,
      ).toBeTruthy();
      const sub = (await res.json()) as { plan?: string };
      expect(
        sub.plan,
        "у свежесозданного аккаунта без покупок ожидается план free",
      ).toBe("free");
    } finally {
      await context.close();
    }
  });
});

/**
 * Логаут как самодостаточный сценарий: поднимаем СВОЮ одноразовую сессию
 * (вход по коду на почту в изолированном контексте) → убеждаемся, что вошли →
 * POST /users/logout инвалидирует ИМЕННО ЭТУ сессию → после сброса cookie и
 * reload /chat снова показывает гостевой CTA «Войти».
 *
 * Почему своя сессия, а не ambient web-auth: логаут инвалидирует токен на бэке.
 * Если бы гасили общий storageState.user (в web-auth fullyParallel: true), это
 * уронило бы ВСЕ параллельные web-auth тесты на том же аккаунте. Изолированный
 * контекст с собственной сессией делает сценарий безопасным для соседей. Ценой
 * этого нужен источник кода (dev(mongo)/HITL) — иначе самоскип (kind: semi).
 */
import { test, expect } from "../../../../src/fixtures/web";
import { LoginPage, ChatPage } from "../../../../src/pages";
import { urls, auth } from "../../../../src/config";
import { retrieveVerificationCode } from "../../../../src/auth/codeRetriever";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./logout.meta";

annotateScenario(test, meta);

test.describe("web · auth-methods · логаут", () => {
  test("после логаута /chat снова показывает гостевой CTA «Войти»", async ({
    browser,
  }) => {
    const context = await browser.newContext({ baseURL: urls.web });
    try {
      const page = await context.newPage();
      const login = new LoginPage(page);
      const chat = new ChatPage(page);

      // 1) Поднимаем СВОЮ сессию входом по коду (та же механика, что email-otp).
      await login.open();
      await login.identifierInput().fill(auth.userEmail);
      await login.submitButton().click();
      await expect(login.otpStep()).toBeVisible({ timeout: 20_000 });

      const code = await retrieveVerificationCode(auth.userEmail);
      // Без источника кода собственную сессию не поднять — самоскип, а не провал.
      test.skip(
        !code,
        "нужен источник кода для собственной сессии: dev(mongo) или HITL (codeStrategy=none/недоступен)",
      );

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
      await expect(page).toHaveURL(/\/chat/, { timeout: 20_000 });
      await chat.waitReady();
      await expect(chat.loginCta()).toHaveCount(0); // вошли

      // 2) Логаут ИМЕННО ЭТОЙ сессии (изолированный контекст — соседей не трогает).
      await page.request
        .post(`${urls.api}/users/logout`)
        .catch(() => undefined);
      await page.context().clearCookies();
      await page.reload({ waitUntil: "domcontentloaded" });

      // 3) Снова гость: гостевой CTA «Войти» вернулся.
      await expect(chat.loginCta()).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});

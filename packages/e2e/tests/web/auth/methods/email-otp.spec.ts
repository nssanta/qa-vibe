import { test, expect } from "../../../../src/fixtures/web";
import { LoginPage, ChatPage } from "../../../../src/pages";
import { urls, auth } from "../../../../src/config";
import { retrieveVerificationCode } from "../../../../src/auth/codeRetriever";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./email-otp.meta";

annotateScenario(test, meta);

/**
 * Полный вход по коду на почту через UI: open → identifier → submit → otpStep
 * → retrieveVerificationCode → заполнить otpInputs → дождаться /chat и что
 * гость больше не гость. Логика повторяет исполнитель шага `login_email_code`
 * (src/templates/registry.ts) как обычный тест, но не роняет прогон при
 * отсутствии источника кода — самоскипается (см. ниже).
 *
 * Отдельный browser-контекст без storageState: спек лежит в каталоге
 * tests/web/auth (подкаталог methods), поэтому Playwright резолвит его ТОЛЬКО
 * в проект `web-auth` (у web-guest эта директория в testIgnore, см.
 * playwright.config.ts), а у web-auth storageState — уже АВТОРИЗОВАННАЯ
 * сессия. Сценарию же нужен именно гость «с нуля», иначе
 * /auth/login у залогиненного может повести себя иначе (редирект и т.п.). Тот
 * же приём — в соседнем tests/web/auth/methods/tariff-session.spec.ts и в
 * tests/web/auth/misc/wrong-password.spec.ts.
 */
test.describe("web · auth-methods · вход по коду на почту (email OTP)", () => {
  test("гость проходит полный вход по коду и перестаёт быть гостем", async ({
    browser,
  }) => {
    const context = await browser.newContext({ baseURL: urls.web });
    try {
      const page = await context.newPage();
      const login = new LoginPage(page);
      const chat = new ChatPage(page);

      await login.open();
      await login.identifierInput().fill(auth.userEmail);
      // Сабмит формы реально шлёт письмо с кодом на auth.userEmail.
      await login.submitButton().click();
      await expect(login.otpStep()).toBeVisible({ timeout: 20_000 });

      const code = await retrieveVerificationCode(auth.userEmail);
      // Самоскип вместо провала: без источника кода слать его на верификацию
      // вслепую нельзя (особенно на проде без HITL/E2E_VERIFICATION_CODE).
      test.skip(
        !code,
        "нужен источник кода: dev(mongo) или HITL (codeStrategy=none/недоступен)",
      );

      const inputs = login.otpInputs();
      const count = await inputs.count();
      const digits = code!.replace(/\D/g, "");
      if (count <= 1) {
        await inputs.first().fill(digits);
      } else {
        // Пофрагментно: по одной цифре в каждое из полей кода.
        for (let i = 0; i < Math.min(count, digits.length); i++) {
          await inputs.nth(i).fill(digits[i]!);
        }
      }

      // Успешная верификация уводит с /auth/login на /chat.
      await expect(page).toHaveURL(/\/chat/, { timeout: 20_000 });
      await chat.waitReady();

      // Гость стал настоящим пользователем: гостевой CTA «Войти» пропал.
      await expect(chat.loginCta()).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

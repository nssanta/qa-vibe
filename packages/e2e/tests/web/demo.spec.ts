import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures/web";
import { ChatPage } from "../../src/pages";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./demo.meta";

annotateScenario(test, meta);

/**
 * Полный гостевой сценарий В ОДНОМ окне (один test() = один браузерный
 * контекст). Показывает и то, что гость МОЖЕТ (написать сообщение, сменить
 * тему и язык), и то, что запрещено (сменить модель / создать папку /
 * создать второй чат → окно «Войти»). Устойчив к исчерпанному дневному лимиту
 * гостя: если бесплатные сообщения кончились, вместо ответа показывается
 * модалка «Дневной лимит сообщений достигнут» — тест распознаёт обе ветки.
 *
 * Под флагом E2E_DEMO=1 — обычный прогон (`npm run test`) не тратит гостевое
 * сообщение. Для визуального наблюдения запускать headed
 * (`E2E_DEMO=1 npm run test:headed --workspace @qa/e2e -- --grep "гостевой сценарий"`).
 */
const DEMO = process.env.E2E_DEMO === "1";
const DWELL_MS = Math.max(0, Number(process.env.E2E_DEMO_DWELL ?? 800) || 0);

/** Закрыть любую всплывшую модалку: кнопкой отмены/закрытия, иначе Escape. */
async function dismissAnyModal(page: Page): Promise<void> {
  for (const name of [/Не сейчас/i, /Отмена/i, /Закрыть/i]) {
    const btn = page.getByRole("button", { name }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      return;
    }
  }
  await page.keyboard.press("Escape").catch(() => {});
}

test.describe("web · полный гостевой сценарий (демо)", () => {
  // Одно окно, один прогон: ретраи открыли бы новые контексты и накопили бы
  // гостевые сообщения до дневного лимита — квота должна остаться нетронутой.
  test.describe.configure({ retries: 0 });

  test("гость: что можно и что под запретом — в одном окне", async ({
    page,
  }) => {
    test.skip(!DEMO, "наглядный сквозной сценарий — запускайте с E2E_DEMO=1");
    test.setTimeout(300_000);

    const chat = new ChatPage(page);
    const html = page.locator("html");
    // Гостевые запреты действий ведут в модал «Войти» (оверлей поверх чата).
    const loginModal = page.getByText(
      "Чтобы разблокировать все функции maracuya.",
      {
        exact: true,
      },
    );
    const cancelLogin = page.getByRole("button", {
      name: "Отмена",
      exact: true,
    });
    // Исчерпанный дневной лимит сообщений — отдельная модалка (не «Войти»).
    const limitModal = page.getByText(/лимит сообщений/i);

    const expectLoginModalThenClose = async () => {
      await expect(loginModal, "должно появиться окно «Войти»").toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page,
        "это модалка, а не переход на /auth/login",
      ).not.toHaveURL(/\/auth\/login/);
      await page.waitForTimeout(DWELL_MS);
      await cancelLogin.click();
      await expect(loginModal).toBeHidden();
    };

    await chat.open();
    await chat.waitReady();

    await test.step("1) МОЖНО: пишет сообщение (ответ либо дневной лимит)", async () => {
      await chat.composer.send("Привет! Ответь, пожалуйста, одним словом.");
      const generating = chat.composer.generatingState();
      await expect(
        generating.or(limitModal),
        "должен пойти ответ ИЛИ всплыть модалка лимита",
      ).toBeVisible({ timeout: 45_000 });
      if (await generating.isVisible().catch(() => false)) {
        await expect(
          chat.composer.sendState(),
          "ответ должен прийти (стрим завершился)",
        ).toBeVisible({ timeout: 120_000 });
      } else {
        // Дневной лимит гостя исчерпан — тоже валидная реакция. Закрываем модалку.
        await page.waitForTimeout(DWELL_MS);
        await dismissAnyModal(page);
        test.info().annotations.push({
          type: "note",
          description:
            "дневной лимит гостя исчерпан → показана модалка лимита (ожидаемо)",
        });
      }
    });

    await test.step("2) НЕЛЬЗЯ: сменить модель → «Войти»", async () => {
      await chat.modelSwitcher.open();
      await chat.modelSwitcher
        .dialog()
        .locator('[data-bot-id]:not([aria-disabled="true"])')
        .first()
        .click();
      await expectLoginModalThenClose();
      if (
        await chat.modelSwitcher
          .dialog()
          .isVisible()
          .catch(() => false)
      ) {
        await page.keyboard.press("Escape");
      }
    });

    await test.step("3) НЕЛЬЗЯ: создать папку → «Войти»", async () => {
      await chat.sidebar.tab("Папки").click();
      await page.getByRole("button", { name: "Новая папка" }).first().click();
      await expectLoginModalThenClose();
      await chat.sidebar.tab("Чаты").click();
    });

    await test.step("4) НЕЛЬЗЯ: создать второй чат → «Войти» (если чат уже есть)", async () => {
      await chat.sidebar.newChatButton().click();
      await page.waitForTimeout(1000);
      if (await loginModal.isVisible().catch(() => false)) {
        await page.waitForTimeout(DWELL_MS);
        await cancelLogin.click();
        await expect(loginModal).toBeHidden();
      } else {
        // У гостя ещё нет ни одного чата (дневной лимит был исчерпан) — тогда
        // второй чат не блокируется. Это ожидаемое поведение, фиксируем.
        await expect(chat.composer.input()).toBeVisible();
        test.info().annotations.push({
          type: "note",
          description:
            "у гостя не было чата (дневной лимит) → гейт второго чата не сработал, это ожидаемо",
        });
      }
    });

    await test.step("5) МОЖНО: сменить тему в настройках (без входа)", async () => {
      await chat.sidebar.settingsButton().click();
      await page
        .getByRole("button", { name: "Персонализация" })
        .first()
        .click();
      // Палитры называются day/night/…; надёжный сигнал тёмной темы — класс
      // `dark` на <html> (ThemeContext переключает именно его), а не имя палитры.
      await page.getByRole("button", { name: "Тёмная" }).first().click();
      await expect(html, "должна включиться тёмная тема").toHaveClass(
        /\bdark\b/,
      );
      await page.waitForTimeout(DWELL_MS);
      await page.getByRole("button", { name: "Светлая" }).first().click();
      await expect(html, "должна включиться светлая тема").not.toHaveClass(
        /\bdark\b/,
      );
      await expect(
        loginModal,
        "смена темы гостю разрешена — без «Войти»",
      ).toBeHidden();
    });

    await test.step("6) МОЖНО: открыть язык в настройках (без входа)", async () => {
      await page.getByRole("button", { name: "Язык" }).first().click();
      await expect(
        page.getByText("English", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("Русский", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        loginModal,
        "язык гостю доступен — без «Войти»",
      ).toBeHidden();
    });
  });
});

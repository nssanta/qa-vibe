import type { Page } from "@playwright/test";
import { test, expect, requireTier, projectTier } from "../../src/fixtures/web";
import { ChatPage, AgentsPanel } from "../../src/pages";
import { urls } from "../../src/config";
import { MODAL_TITLE, type BotTier } from "../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./free-demo.meta";

annotateScenario(test, meta);

/**
 * Наглядный сценарий тарифа Free В ОДНОМ окне (зеркало гостевого демо
 * `tests/web/demo.spec.ts`, но для залогиненного Free-аккаунта). Отличие от
 * гостя: Free авторизован, поэтому гейтящиеся действия показывают настоящие
 * ТАРИФНЫЕ модалки апгрейда (ChoosePlan), а не окно «Войдите» — Plus-модель →
 * «Доступно в Plus и Pro», Pro-модель → «Доступно только в Pro», создание
 * агента → апгрейд. И показывает, что Free МОЖЕТ: базовый чат, создание
 * папок, смена темы/языка.
 *
 * Запускается только под E2E_DEMO=1 и только под проектом web-free
 * (самоскип на остальных). Сессия уже авторизована через предсеянный
 * storageState проекта (см. `requireTier()`/global-setup) — в отличие от
 * source-версии (e2e-qa), явный шаг «вход по коду из Grafana» здесь не нужен.
 */
const DEMO = process.env.E2E_DEMO === "1";
const dwellMs = Math.max(0, Number(process.env.E2E_DEMO_DWELL ?? 2500) || 0);

interface CatalogBot {
  id: string;
  tier?: BotTier;
}

/** Ждёт исчезновения оверлея модалки, чтобы он не перехватывал клики. */
async function waitNoOverlay(page: Page): Promise<void> {
  await page
    .locator(".modal-overlay-safe")
    .first()
    .waitFor({ state: "hidden", timeout: 6000 })
    .catch(() => {});
}

/** Достаёт из живого каталога первого бота нужного класса модели (или null). */
async function findBotByTier(
  page: Page,
  tier: BotTier,
): Promise<CatalogBot | null> {
  const res = await page.request.get(`${urls.api}/bots/list?page=1&limit=100`, {
    headers: { Origin: urls.web },
  });
  if (!res.ok()) return null;
  const body = (await res.json()) as { bots?: CatalogBot[] };
  return (body.bots ?? []).find((b) => b.tier === tier) ?? null;
}

test.describe("tiers · Free — что можно и что под запретом (демо)", () => {
  test.describe.configure({ retries: 0 });

  test("free: базовый чат, тарифные модалки, настройки — в одном окне", async ({
    page,
  }) => {
    test.skip(!DEMO, "наглядный сценарий — запускайте под E2E_DEMO=1");
    test.skip(
      test.info().project.name !== "web-free",
      "сценарий только для проекта web-free",
    );
    requireTier();
    test.setTimeout(300_000);

    const chat = new ChatPage(page);
    const agents = new AgentsPanel(page);
    const html = page.locator("html");
    const notNow = page.getByRole("button", { name: /Не сейчас/i }).first();
    const limitTitle = page.getByText(/лимит сообщений/i);

    const closeUpgradeModal = async () => {
      await page.waitForTimeout(dwellMs);
      await notNow.click();
      await waitNoOverlay(page);
    };

    await test.step("0) аккаунт залогинен и на тарифе Free", async () => {
      expect(projectTier(), "сценарий предполагает проект web-free").toBe(
        "free",
      );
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
        "аккаунт для этого сценария должен быть на плане free",
      ).toBe("free");
    });

    await chat.open();
    await chat.waitReady();

    await test.step("1) МОЖНО: базовое сообщение → ответ или дневной лимит", async () => {
      await chat.composer.send("Привет! Ответь, пожалуйста, одним словом.");
      const generating = chat.composer.generatingState();
      await expect(
        generating.or(limitTitle),
        "ответ ИЛИ модалка дневного лимита",
      ).toBeVisible({ timeout: 45_000 });
      if (await limitTitle.isVisible().catch(() => false)) {
        await closeUpgradeModal();
      } else {
        await expect(
          chat.composer.sendState(),
          "ответ пришёл (стрим завершился)",
        ).toBeVisible({ timeout: 120_000 });
      }
    });

    await test.step("2) НЕЛЬЗЯ: Plus-модель → «Доступно в Plus и Pro»", async () => {
      const bot = await findBotByTier(page, "plus");
      test.skip(!bot, "в каталоге нет plus-модели, чтобы проверить гейт");

      await chat.openSwitcherAndClickBot(bot!.id);
      const gate = chat.upgradeModalByTitle(MODAL_TITLE.featurePlus);
      // Гейт может сработать на выборе или на отправке — если диалог остался
      // открытым и модалка не всплыла, отправляем сообщение.
      const dialogStillOpen = await chat.modelSwitcher
        .dialog()
        .isVisible()
        .catch(() => false);
      if (dialogStillOpen && (await gate.count()) === 0) {
        await page.keyboard.press("Escape").catch(() => {});
      }
      if ((await gate.count()) === 0) {
        await chat.composer.send("тест");
      }
      await expect(gate, "модалка «Доступно в Plus и Pro»").toBeVisible({
        timeout: 15_000,
      });
      await closeUpgradeModal();
      if (
        await chat.modelSwitcher
          .dialog()
          .isVisible()
          .catch(() => false)
      ) {
        await page.keyboard.press("Escape");
      }
    });

    await test.step("3) НЕЛЬЗЯ: Pro-модель → «Доступно только в Pro»", async () => {
      const bot = await findBotByTier(page, "pro");
      test.skip(!bot, "в каталоге нет pro-модели, чтобы проверить гейт");

      await chat.modelSwitcher.open();
      const row = chat.modelSwitcher.optionById(bot!.id);
      // Pro-модели в свитчере иногда выключены («Скоро») — тогда клик недоступен.
      if ((await row.getAttribute("aria-disabled")) === "true") {
        await page.keyboard.press("Escape");
        test.info().annotations.push({
          type: "note",
          description:
            "pro-модель выключена («Скоро») — клик недоступен, гейт не проверяем",
        });
        return;
      }
      await row.scrollIntoViewIfNeeded();
      await row.click();
      const gate = chat.upgradeModalByTitle(MODAL_TITLE.featurePro);
      const dialogHidden = await chat.modelSwitcher
        .dialog()
        .isHidden()
        .catch(() => false);
      if (dialogHidden && (await gate.count()) === 0) {
        await chat.composer.send("тест");
      }
      await expect(gate, "модалка «Доступно только в Pro»").toBeVisible({
        timeout: 15_000,
      });
      await closeUpgradeModal();
      if (
        await chat.modelSwitcher
          .dialog()
          .isVisible()
          .catch(() => false)
      ) {
        await page.keyboard.press("Escape");
      }
    });

    await test.step("4) НЕЛЬЗЯ: создать агента → апгрейд-модалка", async () => {
      await agents.open();
      await agents.newAgentButton().click();
      // Free при создании агента получает апгрейд-модалку («Доступно в Air,
      // Plus и Pro» — см. limitModalContent.ts, case "feature") — не окно «Войдите».
      await expect(
        page
          .getByText(
            /Доступно в Air, Plus и Pro|Доступно в Plus и Pro|Доступно только в Pro/i,
          )
          .first(),
        "апгрейд-модалка (не форма создания агента)",
      ).toBeVisible({ timeout: 10_000 });
      await closeUpgradeModal();
      await chat.sidebar.tab("Чаты").click();
    });

    await test.step("5) МОЖНО: создать папку (без апгрейда)", async () => {
      await chat.sidebar.tab("Папки").click();
      await page.getByRole("button", { name: "Новая папка" }).first().click();
      // Free может создавать папки — открывается форма, а не апгрейд-модалка.
      await expect(
        notNow,
        "не должно быть апгрейд-модалки при создании папки",
      ).toBeHidden();
      await page.waitForTimeout(dwellMs);
      await page.keyboard.press("Escape").catch(() => {});
      await chat.sidebar.tab("Чаты").click();
    });

    await test.step("6) МОЖНО: тема и язык в настройках", async () => {
      await chat.sidebar.settingsButton().click();
      // ВНИМАНИЕ (находка): пункт навигации настроек, ведущий к теме, сейчас
      // называется «Персонализация» (SettingsSidebar.tsx, navItems id
      // "appearance" → label t("sidebar.personalization")) — «Оформление»
      // (sidebar.appearance) в текущем фронте не привязан ни к одной кнопке
      // (сверено по исходнику maracuya_web/dev). Наш `SettingsPage.navItem`
      // такого варианта не знает — используем текст напрямую, не трогая
      // общий page-object (см. отчёт по задаче #44).
      await page
        .getByRole("button", { name: "Персонализация" })
        .first()
        .click();
      const dark = page.getByRole("button", { name: "Тёмная" }).first();
      const hasThemeCards = await dark
        .waitFor({ state: "visible", timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      if (hasThemeCards) {
        await dark.click();
        await expect(html, "тёмная тема").toHaveClass(/\bdark\b/);
        await page.waitForTimeout(dwellMs);
        await page.getByRole("button", { name: "Светлая" }).first().click();
        await expect(html, "светлая тема").not.toHaveClass(/\bdark\b/);
      }
      await page.getByRole("button", { name: "Язык" }).first().click();
      await expect(
        page.getByText("English", { exact: true }).first(),
      ).toBeVisible();
    });
  });
});

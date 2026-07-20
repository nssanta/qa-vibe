import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { requireEnvCapability } from "../../../../src/capabilities";
import { SettingsPage, BillingPanel } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./payment-popup.meta";

annotateScenario(test, meta);

test.describe("web · биллинг · попап пополнения баланса", () => {
  test.beforeEach(() => requireUserAuth());

  test("клик «Пополнить» открывает диалог выбора суммы с видимыми пакетами", async ({
    page,
  }) => {
    requireEnvCapability(
      test.skip,
      "credit-topup",
      "открываем реальный флоу пополнения (без ввода карты)",
    );
    test.setTimeout(30_000);

    const settings = new SettingsPage(page);
    const billing = new BillingPanel(page);
    await settings.open();

    await expect(billing.topUpButton()).toBeVisible();
    await billing.topUpButton().click();

    // Диалог выбора суммы (TopUpModal) открылся, пакеты видны. Пакеты
    // приходят асинхронно (`getTopUpPackages()`, скелетон-заглушка на время
    // загрузки без единой кнопки) — ждём появления авторетраящимся `expect`,
    // а не разовым `.count()` (он не ждёт и ловит скелетон).
    await expect(billing.topUpDialog()).toBeVisible();
    await expect(billing.topUpDescription()).toBeVisible();
    await expect(billing.topUpPackageButtons().first()).toBeVisible({
      timeout: 10_000,
    });
    const packageCount = await billing.topUpPackageButtons().count();
    expect(
      packageCount,
      "должен быть виден хотя бы один пакет пополнения",
    ).toBeGreaterThan(0);
  });

  // НЕДОСТУПНО В UI НА ЭТОМ СТЕНДЕ (живой прогон на dev, 2026-07-19) — двойная
  // находка, зафиксирована с цитатами, а не обойдена молча:
  //
  // 1) ИНФРАСТРУКТУРА (calculation-service / dev): реальный вызов
  //    `POST /payments/user/topup` (`topupBalance()`, `userApi.ts`) отвечает
  //    `400 {"error":"tinkoff init: tinkoff credentials are not configured"}`
  //    — на dev-стенде не настроены credentials Т-Банк, поэтому платёжная
  //    сессия принципиально не может быть создана, и дойти до реального
  //    iframe/виджета Т-Банк с этого стенда сейчас невозможно.
  //
  // 2) ФРОНТ-БАГ (`maracuya_web/src/components/Settings/components/
  //    TinkoffPaymentModal.tsx`): когда `initiatePayment()` падает, код
  //    переводит `mode` в `"error"` (строки 453, 482, 497), но ни одна ветка
  //    JSX это не проверяет — отрисовываются только `showConsent` (557),
  //    `isLoading && !error` (666), `showWidget` (675), `showIframe` (681);
  //    ветки `mode === "error"` нет вообще. Модалка молча остаётся пустым
  //    оверлеем без КАКОГО-ЛИБО сообщения пользователю — тупик независимо от
  //    причины сбоя инициации (не только от находки №1).
  //
  // test.fixme — недоступно в UI сейчас; переоткрыть после настройки Tinkoff
  // credentials на dev И/ИЛИ починки рендера ошибки в TinkoffPaymentModal.
  test.fixme("выбор пакета доходит до реальной платёжной формы Т-Банк (виджет/iframe), без ввода карты", async ({
    page,
  }) => {
    requireEnvCapability(
      test.skip,
      "credit-topup",
      "открываем реальный флоу инициации платежа (без ввода карты)",
    );
    test.setTimeout(60_000);

    const settings = new SettingsPage(page);
    const billing = new BillingPanel(page);
    await settings.open();
    await billing.topUpButton().click();
    await expect(billing.topUpPackageButtons().first()).toBeVisible({
      timeout: 10_000,
    });

    await billing.topUpPackageButtons().first().click();
    await billing.waitForPaymentFormReady();
    await expect(billing.tinkoffFrame().first()).toBeVisible();
  });
});

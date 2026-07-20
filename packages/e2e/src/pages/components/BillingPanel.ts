import type { Locator, Page } from "@playwright/test";

/**
 * Панель баланса/платежей в настройках (`SettingsPage`, секция «Аккаунт и
 * подписки»). Исходники фронта (`maracuya_web`, ветка `dev`):
 * `src/components/Settings/components/{Subscription,TopUpModal,
 * TinkoffPaymentModal}.tsx`.
 *
 * НАВИГАЦИЯ: секция «Баланс» рендерится СРАЗУ на голом `/settings` (без
 * `?section=...`) — `getSectionFromParams` в `SettingsPage.tsx` дефолтит на
 * `"subscription"`, когда query-параметра нет или он невалиден. Значит
 * достаточно `SettingsPage.open()`, отдельный клик по пункту навигации
 * «Аккаунт и подписки» не обязателен (см. `support-page.spec.ts`, где точно
 * так же голый `/settings` открывает дефолтную секцию).
 *
 * ВАЖНО (подтверждено чтением кода, не угадано): баланс (`rubBalance` =
 * `balances.find(b => b.currency === "RUB")`) НЕ обновляется реактивно после
 * отправки сообщения/регенерации — `refreshBalances()` вызывается только при
 * монтировании экрана (`Subscription.tsx`, `useEffect`) и после платежа/
 * промокода. Чат/регенерация НИКАК не триггерят рефетч баланса (SSE-пайплайн
 * чата и `useUserStore` не связаны). Проверять изменение баланса после траты
 * нужно повторным визитом `/settings` (полный ремаунт компонента), а не в
 * рамках уже открытой страницы — см. `readBalance()` ниже, который сам ждёт
 * видимости значения, но не делает reload.
 *
 * ВАЖНАЯ НАХОДКА (живой прогон на dev, 2026-07-19): этот баланс — это ТОЛЬКО
 * пополненный («купленный») кошелёк (`subscription.purchasedCreditsTooltip`:
 * «доступны на любом тарифе и не сгорают»). Обычная трата сообщений на
 * активном тарифе (Pro) списывается из ОТДЕЛЬНОЙ месячной квоты тарифа
 * (`subscription.resetInfo`: «ежемесячные кредиты обновятся через N дн.»,
 * списывается первой — `subscription.earliestUsage`), которая в текущей
 * упрощённой версии `Subscription.tsx` НИГДЕ не отображается (переводы
 * `subscription.tokenBalance`/`totalAvailableCredits`/`purchasedCredits` есть
 * в локали, но ни один компонент их не рендерит — мёртвые строки старой
 * версии экрана). Поэтому баланс из этой панели закономерно НЕ уменьшается
 * после обычной траты сообщения/регенерации — это не баг теста, а реальное
 * поведение продукта. Прямой синхронный сигнал факта списания — «Итого» в
 * попапе «Разбивка стоимости» конкретного сообщения (см.
 * `costBreakdownTotalValue()`/`readCostBreakdownTotal()` ниже) — он не
 * зависит от того, из какого бакета оплачено, и не подвержен асинхронной
 * реконсиляции calculation-service.
 */
export class BillingPanel {
  constructor(private readonly page: Page) {}

  /** Подпись «Баланс» над суммой (`subscription.creditBalance`). */
  balanceLabel(): Locator {
    return this.page.getByText("Баланс", { exact: true });
  }

  /**
   * Значение баланса в рублях (`formatRubles`: `₽1 234,56`) — `<span>` в той
   * же строке, что и подпись (родитель подписи — `<section>`).
   */
  balanceValue(): Locator {
    return this.balanceLabel().locator("..").locator("span");
  }

  /**
   * Читает и парсит текущий баланс (число рублей) из отображаемого текста.
   * `formatRubles` рендерит `₽1 234,56` (символ ₽, пробел-разделитель тысяч,
   * запятая как десятичный разделитель) — приводим к обычному `Number`.
   */
  async readBalance(): Promise<number> {
    await this.balanceValue().waitFor({ state: "visible" });
    const raw = (await this.balanceValue().innerText()).trim();
    const normalized = raw
      .replace(/[^\d,.\s ]/g, "")
      .replace(/[\s ]/g, "")
      .replace(",", ".");
    return Number.parseFloat(normalized);
  }

  /** Кнопка «Пополнить» (`subscription.topUpButton`) рядом с балансом. */
  topUpButton(): Locator {
    return this.page.getByRole("button", { name: "Пополнить" });
  }

  // ── TopUpModal (выбор суммы пополнения, ДО платёжной формы) ────────────

  /**
   * Диалог выбора суммы (`TopUpModal`): `role="dialog"`, `aria-label` —
   * заголовок (`subscription.topUp.title`).
   */
  topUpDialog(): Locator {
    return this.page.getByRole("dialog", { name: "Пополните свой аккаунт" });
  }

  /** Описание диалога («Выберите сумму для пополнения баланса»). */
  topUpDescription(): Locator {
    return this.topUpDialog().getByText(
      "Выберите сумму для пополнения баланса.",
    );
  }

  /**
   * Кнопки пакетов пополнения (сумма + «Мгновенное пополнение»). Матчим по
   * наличию цифры в доступном имени («1000 RUB Мгновенное пополнение» —
   * реальный `price_label` с dev-стенда содержит код валюты `RUB`, а не
   * символ `₽`) — так отсекается кнопка «Отмена» в футере того же диалога
   * без цифр.
   */
  topUpPackageButtons(): Locator {
    return this.topUpDialog().getByRole("button", { name: /\d/ });
  }

  /** Кнопка отмены в диалоге выбора суммы. */
  topUpCancelButton(): Locator {
    return this.topUpDialog().getByRole("button", { name: "Отмена" });
  }

  // ── TinkoffPaymentModal (виджет/iframe оплаты) ─────────────────────────
  // ДАЛЬШЕ ВВОДА ДАННЫХ КАРТЫ НЕ ИДЁМ — только проверяем, что флоу доходит до
  // реальной платёжной формы Т-Банк.

  /** Индикатор инициализации платёжной формы (`payment.modal.loading`). */
  paymentLoadingIndicator(): Locator {
    return this.page.getByText("Инициализируем платежную форму...");
  }

  /**
   * Любой фрейм процессинга Т-Банк: основной хостед-фрейм (iframe-режим,
   * `title="Оплата Т-Банк"`, `payment.modal.iframeTitle`) ИЛИ виджет SpeedPay
   * (SDK монтирует свои платёжные кнопки внутрь контейнера как iframe без
   * стабильного заголовка/класса — матчим дополнительно по домену `src`,
   * т.к. `TinkoffPaymentModal.tsx` грузит `integrationjs.tbank.ru`).
   */
  tinkoffFrame(): Locator {
    return this.page.locator(
      'iframe[title="Оплата Т-Банк"], iframe[src*="tbank"], iframe[src*="tinkoff"]',
    );
  }

  /**
   * Ждёт реального появления платёжной формы Т-Банк (виджет/iframe) после
   * клика по пакету пополнения. НЕ ждёт и не трогает ввод карты — это конец
   * проверяемого флоу.
   */
  async waitForPaymentFormReady(timeoutMs = 30_000): Promise<void> {
    await this.tinkoffFrame()
      .first()
      .waitFor({ state: "visible", timeout: timeoutMs });
  }

  // ── BillingPopup («Разбивка стоимости» конкретного сообщения) ──────────
  // Открывается кнопкой `MessageList.costBreakdownButton()` (тултип «$» на
  // сообщении, доступна и гостю). Здесь — только чтение содержимого уже
  // открытого попапа (`maracuya_web/src/components/ChatPage/new/
  // BillingPopup.tsx`), сам триггер остаётся в MessageList (эта панель его
  // не дублирует).

  /**
   * Строка «Итого» (`billing.totalCost`) в открытом попапе разбивки
   * стоимости — контейнер подписи и значения (два `<span>` в одной строке).
   */
  costBreakdownTotalRow(): Locator {
    return this.page.getByText("Итого", { exact: true }).locator("..");
  }

  /**
   * Значение «Итого» (`formatRub`: 3 знака после ТОЧКИ, например `0.015 ₽` —
   * не запятая, в отличие от `formatRubles` кошелька).
   */
  costBreakdownTotalValue(): Locator {
    return this.costBreakdownTotalRow().locator("span").last();
  }

  /**
   * Читает и парсит реальную стоимость конкретного сообщения (₽) из уже
   * открытого попапа «Разбивка стоимости». В отличие от `readBalance()`
   * (кошелёк) — это прямой синхронный сигнал факта списания, см. докстринг
   * класса.
   */
  async readCostBreakdownTotal(): Promise<number> {
    await this.costBreakdownTotalValue().waitFor({ state: "visible" });
    const raw = (await this.costBreakdownTotalValue().innerText()).trim();
    return Number.parseFloat(raw.replace(/[^\d.]/g, ""));
  }
}

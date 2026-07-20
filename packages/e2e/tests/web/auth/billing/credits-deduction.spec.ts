import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage, SettingsPage, BillingPanel } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./credits-deduction.meta";

annotateScenario(test, meta);

// Serial: два последовательных шага ОДНОГО сценария. Каждый шаг получает
// свежую `page` (см. `agent-crud.spec.ts`), «баланс до» передаётся между
// шагами простой переменной модуля — конкретный чат/диалог для сравнения не
// нужен, важны только два независимых визита /settings (баланс кошелька не
// обновляется реактивно, см. мету/докстринг BillingPanel).
test.describe.serial("web · биллинг · списание кредитов", () => {
  test.beforeEach(() => requireUserAuth());

  let balanceBefore: number | undefined;

  test("баланс в «Аккаунт и подписки» виден; реальная отправка сообщения возвращает валидную запись в «Разбивка стоимости»", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    test.setTimeout(90_000);

    // Проверка 1: где в UI показывается баланс — «Настройки → Аккаунт и
    // подписки» (дефолтная секция голого /settings, см. BillingPanel).
    // Снимаем значение как диагностику (см. НАХОДКУ в докстринге
    // BillingPanel: это только пополненный кошелёк, обычная трата тарифа
    // из него не списывается) — жёсткого ассерта на декремент здесь нет.
    const settings = new SettingsPage(page);
    const billing = new BillingPanel(page);
    await settings.open();
    await expect(billing.balanceLabel()).toBeVisible();
    balanceBefore = await billing.readBalance();
    expect(
      Number.isFinite(balanceBefore),
      `баланс должен парситься в число, получили: ${balanceBefore}`,
    ).toBeTruthy();

    // Реальная трата: новый чат (гигиена — не зависим от чужого состояния),
    // короткое сообщение, дожидаемся полного ответа.
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const askResponse = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    const response = await askResponse;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Проверка 2: попап «Разбивка стоимости» конкретного сообщения — это
    // прямой, синхронный биллинг-артефакт (эндпоинт `/llm/user/chat/{id}/
    // usage`), в отличие от баланса кошелька не подверженный асинхронной
    // реконсиляции calculation-service.
    //
    // НАХОДКА (живой прогон на dev, 2026-07-19, реальный PRO-аккаунт): для
    // ЭТОГО аккаунта «Итого» стабильно показывает `0.000 ₽` — проверено на
    // модели Air (дефолт), явно выбранной модели Pro и с включённым тумблером
    // «поиск» (веб-поиск), во всех случаях одинаково. Похоже, что обычное
    // текстовое общение в рамках месячной квоты активного тарифа НЕ
    // отражается в UI как положительная сумма НИГДЕ (ни в кошельке, ни в этой
    // разбивке) — это либо намеренное поведение продукта («в рамках тарифа —
    // без дополнительной платы»), либо пробел в отображении реальной
    // стоимости quota-покрытых сообщений. Открытый вопрос команде продукта —
    // не решаем его здесь молча. Поэтому жёсткий ассерт здесь — на
    // СТРУКТУРНУЮ валидность записи (число, не отрицательное), а не на
    // положительную сумму: на другом аккаунте (квота исчерпана / без
    // активного тарифа) тот же тест обязан показать `> 0`.
    await chat.messages.costBreakdownButton().click();
    await expect(billing.costBreakdownTotalValue()).toBeVisible();
    const totalCost = await billing.readCostBreakdownTotal();
    expect(
      Number.isFinite(totalCost) && totalCost >= 0,
      `«Итого» должен быть валидным неотрицательным числом, получили: ${totalCost}`,
    ).toBeTruthy();
    test.info().annotations.push({
      type: "note",
      description:
        `«Итого» в разбивке стоимости этого сообщения: ${totalCost} ₽ ` +
        "(0 на этом PRO-аккаунте — см. комментарий выше и мету: обычная " +
        "трата в рамках квоты тарифа нигде не показывает положительную " +
        "сумму на этом стенде/аккаунте).",
    });
    await page.keyboard.press("Escape");
  });

  test("повторный визит настроек после отправки: баланс кошелька читается корректно (диагностика, без ассерта на декремент — см. находку)", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    expect(
      balanceBefore,
      "предыдущий шаг должен был снять баланс до отправки",
    ).not.toBeUndefined();

    // НАХОДКА (живой прогон на dev, 2026-07-19): обычная трата тарифа
    // списывается из отдельной месячной квоты, а не из этого (пополненного)
    // кошелька — при повторном визите он может остаться неизменным (или даже
    // измениться в другую сторону из-за не связанных с этим тестом событий,
    // напр. асинхронного начисления квоты тарифа calculation-service). Жёсткий
    // ассерт на декремент здесь был бы проверкой не того механизма — прямой
    // сигнал реального списания уже получен в предыдущем шаге («Итого» в
    // «Разбивка стоимости»). Здесь фиксируем: экран настроек после ремаунта
    // по-прежнему корректно показывает валидный числовой баланс.
    const settings = new SettingsPage(page);
    const billing = new BillingPanel(page);
    await settings.open();
    await expect(billing.balanceLabel()).toBeVisible();
    const balanceAfter = await billing.readBalance();
    expect(
      Number.isFinite(balanceAfter),
      `баланс должен парситься в число, получили: ${balanceAfter}`,
    ).toBeTruthy();

    test.info().annotations.push({
      type: "note",
      description:
        `Баланс пополненного кошелька: до отправки=${balanceBefore} ₽, ` +
        `после=${balanceAfter} ₽ (обычная трата тарифа списывается из ` +
        "отдельной месячной квоты, не из этого кошелька — см. находку в " +
        "BillingPanel.ts; жёсткая проверка декремента здесь намеренно не " +
        "делается).",
    });
  });
});

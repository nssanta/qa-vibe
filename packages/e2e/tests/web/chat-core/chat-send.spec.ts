import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { flags } from "../../../src/config";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./chat-send.meta";

annotateScenario(test, meta);

test.describe("web · chat-core · создание чата и отправка сообщения", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("«Новый чат» сбрасывает composer — либо предлагает войти, если гость уже занял свой единственный диалог", async ({
    page,
  }) => {
    // Реальное поведение (ChatPage/index.tsx handleCreateChat): гость может
    // иметь только один диалог. Если он уже создан (другим тестом этого же
    // прогона — storageState.guest общий на весь набор), клик по «Новый чат»
    // не сбрасывает composer, а открывает модалку входа («Войдите»). Если же
    // диалог ещё не создан, composer действительно очищается. Оба исхода —
    // ожидаемое поведение продукта, тест проверяет тот, что фактически случился.
    const app = new WebApp(page);
    const draft = "черновик, который должен исчезнуть или остаться нетронутым";
    await app.composer().click();
    await app.composer().fill(draft);

    await app.newChatButton().click();

    const authModalTitle = page.getByText("Войдите", { exact: true });
    if (await authModalTitle.isVisible({ timeout: 3_000 }).catch(() => false)) {
      // Гость уже использовал единственный доступный диалог.
      await expect(app.composer()).toHaveValue(draft);
      await page.getByRole("button", { name: "Отмена" }).click();
      await expect(authModalTitle).toBeHidden();
    } else {
      // Первый «новый чат» гостя в этом прогоне — composer действительно сбрасывается.
      await expect(app.composer()).toHaveValue("");
      await expect(page.locator('[data-state="send"]')).toBeDisabled();
    }

    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
  });

  test("гость отправляет сообщение и получает ответ ассистента", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    const app = new WebApp(page);

    const messagesBefore = await app.messageContainers().count();

    const askResponse = app.waitForChatAskResponse();
    await app.sendMessage("Ответь одним словом: старт");
    const response = await askResponse;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();

    // Композер возвращается в состояние "send" после окончания стриминга.
    await expect(page.locator('[data-state="send"]')).toBeVisible({
      timeout: 60_000,
    });

    // Появился новый контейнер сообщения (ответ ассистента) с непустым текстом.
    await expect(async () => {
      expect(await app.messageContainers().count()).toBeGreaterThan(
        messagesBefore,
      );
    }).toPass({ timeout: 15_000 });
    const replyText = (await app.lastMessage().innerText()).trim();
    expect(
      replyText.length,
      "assistant reply should not be empty",
    ).toBeGreaterThan(0);

    // Разбивка стоимости: кнопка на сообщении открывает попап с итогом.
    const billingButton = app.costBreakdownButton();
    if (await billingButton.isVisible().catch(() => false)) {
      await billingButton.click();
      await expect(app.costBreakdownTotal()).toBeVisible({ timeout: 10_000 });
    } else {
      test.info().annotations.push({
        type: "note",
        description:
          "Кнопка разбивки стоимости не найдена на сообщении — элемент недоступен гостю в этой сборке.",
      });
    }
  });
});

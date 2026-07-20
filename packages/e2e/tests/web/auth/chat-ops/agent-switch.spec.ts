import type { Locator } from "@playwright/test";
import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./agent-switch.meta";

annotateScenario(test, meta);

/**
 * Находит в открытом диалоге переключателя моделей первую опцию, чья подпись
 * реально отличается от текущей (`modelBefore`) — клик по уже выбранной
 * модели является no-op (см. ChatAgentSwitcher.handleSelectBot). Предпочитает
 * дешёвую модель «Air», если она не совпадает с текущей.
 */
async function pickDifferentModelOption(
  chat: ChatPage,
  modelBefore: string,
): Promise<{ locator: Locator; label: string }> {
  const options = chat.modelSwitcher.options();
  await expect(options.first()).toBeVisible({ timeout: 10_000 });
  const count = await options.count();

  if (modelBefore !== "Air") {
    const air = chat.modelSwitcher.option("Air");
    if ((await air.count()) > 0) {
      return { locator: air, label: "Air" };
    }
  }

  for (let i = 0; i < count; i += 1) {
    const label = (await options.nth(i).innerText()).trim();
    if (label && label !== modelBefore) {
      return { locator: options.nth(i), label };
    }
  }

  test.skip(true, "нет модели, отличной от текущей, для проверки переключения");
  throw new Error("unreachable — test.skip(true) always aborts the test");
}

test.describe("web · chat-ops · смена модели залогиненным пользователем", () => {
  test.beforeEach(() => requireUserAuth());

  test("смена модели на «Air» проходит без модалки входа и остаётся выбранной", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const modelBefore = (await chat.modelSwitcher.toggle().innerText()).trim();

    await chat.modelSwitcher.open();
    await expect(chat.modelSwitcher.dialog()).toBeVisible();

    // Дешёвая модель "Air" (Maracuya Air — самый дешёвый локальный тир).
    // Если она уже выбрана — берём первую опцию списка, чья подпись реально
    // отличается от текущей (иначе клик по уже выбранной модели — no-op,
    // см. ChatAgentSwitcher.handleSelectBot).
    const { locator: targetOption, label: targetLabel } =
      await pickDifferentModelOption(chat, modelBefore);

    await targetOption.click();

    // Гостю выбор модели блокирует useGuestGuard и открывает модалку
    // «Войдите» (см. chat-model-switcher.spec.ts) — у залогиненного её быть
    // не должно, модель реально переключается.
    await expect(page.getByText("Войдите", { exact: true })).toHaveCount(0);
    await expect(chat.modelSwitcher.dialog()).toBeHidden({ timeout: 10_000 });
    await expect(chat.modelSwitcher.toggle()).toHaveText(targetLabel, {
      timeout: 10_000,
    });
  });

  test("отправка сообщения после смены модели доходит до ответа", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос (и возможный cold-start дешёвой модели) — глобальный
    // таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const modelBefore = (await chat.modelSwitcher.toggle().innerText()).trim();
    await chat.modelSwitcher.open();
    await expect(chat.modelSwitcher.dialog()).toBeVisible();

    const { locator: targetOption } = await pickDifferentModelOption(
      chat,
      modelBefore,
    );
    await targetOption.click();
    await expect(chat.modelSwitcher.dialog()).toBeHidden({ timeout: 10_000 });

    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    const response = await ask;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask (after model switch) → ${response.status()}`,
    ).toBeTruthy();
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    const replyText = (await chat.messages.last().innerText()).trim();
    expect(
      replyText.length,
      "assistant reply should not be empty",
    ).toBeGreaterThan(0);
  });
});

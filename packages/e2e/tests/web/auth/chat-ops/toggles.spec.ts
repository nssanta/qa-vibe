import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./toggles.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · тумблеры инструментов композера", () => {
  test.beforeEach(() => requireUserAuth());

  test("«поиск» и «глубокое исследование» переключаются визуально", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const search = chat.composer.toolToggle("поиск");
    const deepResearch = chat.composer.toolToggle("глубокое исследование");
    await expect(search).toBeVisible();
    await expect(deepResearch).toBeVisible();

    // Состояние тумблера — общий пользовательский preference (не сбрасывается
    // при создании нового чата), поэтому не полагаемся на конкретное исходное
    // значение — только на то, что клик его переключает, и возвращаем как было.
    const searchBefore = await search.getAttribute("aria-pressed");
    const deepBefore = await deepResearch.getAttribute("aria-pressed");

    try {
      await search.click();
      await expect(search).toHaveAttribute(
        "aria-pressed",
        String(searchBefore !== "true"),
      );

      await deepResearch.click();
      await expect(deepResearch).toHaveAttribute(
        "aria-pressed",
        String(deepBefore !== "true"),
      );
    } finally {
      // Возвращаем оба тумблера в исходное состояние, чтобы не оставлять
      // побочный эффект на общем dev-аккаунте для последующих прогонов.
      const searchNow = await search.getAttribute("aria-pressed");
      if (searchNow !== searchBefore) await search.click();
      const deepNow = await deepResearch.getAttribute("aria-pressed");
      if (deepNow !== deepBefore) await deepResearch.click();
    }

    await expect(search).toHaveAttribute(
      "aria-pressed",
      searchBefore ?? "false",
    );
    await expect(deepResearch).toHaveAttribute(
      "aria-pressed",
      deepBefore ?? "false",
    );
  });

  test("@quarantine отправка сообщения с включённым тумблером «поиск» доходит до ответа", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальная отправка с поиском обычно медленнее обычного ask — глобальный
    // таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const search = chat.composer.toolToggle("поиск");
    const searchBefore = await search.getAttribute("aria-pressed");

    try {
      if (searchBefore !== "true") {
        await search.click();
        await expect(search).toHaveAttribute("aria-pressed", "true");
      }

      const ask = chat.composer.waitForAskResponse();
      await chat.composer.send(
        "Ответь одним словом, без поиска в интернете не нужно: тест",
      );
      const response = await ask;
      expect(
        response.ok(),
        `POST .../llm/user/chat/ask (search on) → ${response.status()}`,
      ).toBeTruthy();
      await expect(chat.composer.generatingState()).toHaveCount(0, {
        timeout: 90_000,
      });

      const replyText = (await chat.messages.last().innerText()).trim();
      expect(replyText.length).toBeGreaterThan(0);
    } finally {
      const searchNow = await search.getAttribute("aria-pressed");
      if (searchNow !== searchBefore) await search.click();
    }
  });
});

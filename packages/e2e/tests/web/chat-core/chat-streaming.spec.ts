import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { flags } from "../../../src/config";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./chat-streaming.meta";

annotateScenario(test, meta);

test.describe("web · chat-core · стриминг ответа", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("composer переходит в generating и обратно в send вокруг реального стрима", async ({
    page,
  }) => {
    const app = new WebApp(page);

    const askResponse = app.waitForChatAskResponse();
    await app.sendMessage("Ответь одним словом: поток");

    // Composer переходит в состояние генерации почти сразу после клика — проверяем
    // это ДО ожидания сетевого промиса, иначе на короткий ответ можно проскочить
    // всё окно генерации, пока мы ждём резолва запроса.
    await expect(page.locator('[data-state="generating"]')).toBeVisible({
      timeout: 15_000,
    });

    // Запрос к оркестратору действительно ушёл (устойчивее гонки с DOM-состоянием).
    const response = await askResponse;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();

    // Стрим завершился — composer вернулся к отправке.
    await expect(page.locator('[data-state="send"]')).toBeVisible({
      timeout: 60_000,
    });

    const replyText = (await app.lastMessage().innerText()).trim();
    expect(
      replyText.length,
      "assistant reply should be non-empty once streaming settles",
    ).toBeGreaterThan(0);
  });
});

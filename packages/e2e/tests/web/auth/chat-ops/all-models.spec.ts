import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./all-models.meta";

annotateScenario(test, meta);

/**
 * Потолок числа моделей, перебираемых за один прогон. Существующие
 * chat-ops-тесты всегда шлют ask на дефолтной модели либо на дешёвой «Air»
 * (см. agent-switch.spec.ts) — ни один не проверяет остальные модели каталога.
 * Полный перебор дорог по квоте и времени, поэтому берём первые N опций
 * списка и логируем, сколько реально перебрано из скольких.
 */
const MAX_MODELS = 6;

test.describe("web · chat-ops · перебор моделей", () => {
  test.beforeEach(() => requireUserAuth());

  test("короткое сообщение доходит до непустого ответа на каждой из первых N моделей", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // До MAX_MODELS реальных ask-запросов подряд (возможен cold-start
    // дешёвых локальных моделей) — глобальный таймаут теста (90с,
    // playwright.config.ts) тесен для этого; поднимаем локально.
    test.setTimeout(10 * 60_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    // Свой новый чат — не зависим от чужого состояния/истории.
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    // Собираем подписи опций ДО отправки сообщений: сам список опций —
    // рантаймовый (зависит от каталога моделей на окружении), поэтому
    // параметризовать test() именами на этапе сбора тестов Playwright
    // невозможно — вместо этого один тест с циклом внутри и test.step() на
    // каждую модель для читаемого лога шагов.
    const modelNames =
      await test.step("собрать список доступных моделей", async () => {
        await chat.modelSwitcher.open();
        await expect(chat.modelSwitcher.dialog()).toBeVisible({
          timeout: 10_000,
        });
        const options = chat.modelSwitcher.options();
        await expect(options.first()).toBeVisible({ timeout: 10_000 });
        const total = await options.count();
        const labels: string[] = [];
        for (let i = 0; i < total; i += 1) {
          const label = (await options.nth(i).innerText()).trim();
          if (label) labels.push(label);
        }
        await page.keyboard.press("Escape");
        await expect(chat.modelSwitcher.dialog()).toBeHidden({
          timeout: 10_000,
        });
        return labels;
      });

    expect(
      modelNames.length,
      "model switcher options list should not be empty",
    ).toBeGreaterThan(0);

    const namesToRun = modelNames.slice(0, MAX_MODELS);
    // eslint-disable-next-line no-console
    console.log(
      `[web.chat-all-models] перебор ${namesToRun.length} из ${modelNames.length} ` +
        `моделей (лимит ${MAX_MODELS}): ${namesToRun.join(", ")}`,
    );

    for (const name of namesToRun) {
      await test.step(`модель: ${name}`, async () => {
        await test.step("выбрать модель в переключателе", async () => {
          // Клик по уже выбранной модели — no-op на фронте
          // (ChatAgentSwitcher.handleSelectBot), диалог не закроется — если
          // модель уже активна (например дефолтная в первой итерации),
          // пропускаем клик и просто проверяем тоггл.
          const current = (
            await chat.modelSwitcher.toggle().innerText()
          ).trim();
          if (current !== name) {
            await chat.selectModel(name);
          }
          await expect(chat.modelSwitcher.toggle()).toHaveText(name, {
            timeout: 10_000,
          });
        });

        const replyText =
          await test.step("отправить сообщение и дождаться ответа", async () => {
            const ask = chat.composer.waitForAskResponse();
            await chat.composer.send("Ответь одним словом: тест");
            const response = await ask;
            expect(
              response.ok(),
              `POST .../llm/user/chat/ask (модель ${name}) → ${response.status()}`,
            ).toBeTruthy();
            await expect(chat.composer.generatingState()).toHaveCount(0, {
              timeout: 60_000,
            });
            return (await chat.messages.last().innerText()).trim();
          });

        await test.step("проверить, что ответ непустой", async () => {
          expect(
            replyText.length,
            `assistant reply for model "${name}" should not be empty`,
          ).toBeGreaterThan(0);
        });
      });
    }
  });
});

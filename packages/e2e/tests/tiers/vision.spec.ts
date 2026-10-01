import { resolve } from "node:path";
import {
  test,
  expect,
  requireTier,
  requireSpendAllowed,
  projectTier,
} from "../../src/fixtures/web";
import { ChatPage } from "../../src/pages";
import { rootDir } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./vision.meta";

annotateScenario(test, meta);

/**
 * Фикстура-картинка: сплошной красный квадрат (240×240 PNG, ~0.5 КБ). Лежит
 * отдельно от `tests/web/auth/rag/fixtures` (текстовые RAG-вложения) и от
 * `packages/e2e/fixtures/` (чужая незакоммiченная фича вложений — трогать
 * запрещено, см. CLAUDE.md задачи) — специально заведённая ненагруженная
 * фикстура под vision-проверку одним однозначным цветом.
 */
const VISION_IMAGE_FILE = resolve(
  rootDir,
  "tests/web/vision/assets/qa-vision-red-square.png",
);
const VISION_IMAGE_FILE_NAME = "qa-vision-red-square.png";

/** Подстроки, любая из которых доказывает, что модель назвала красный цвет. */
const RED_HINTS = ["красн", "red"];

test.describe("tiers · vision · чтение картинки моделью", () => {
  test.beforeEach(() => requireTier());

  test("модель называет цвет приложенной картинки", async ({ page }) => {
    const tier = projectTier();
    // Фаза 4 просила именно air/plus/pro — free вне охвата этой задачи.
    test.skip(
      tier === "free",
      "vision-проверка ограничена тарифами air/plus/pro (см. .meta.ts)",
    );
    requireSpendAllowed();
    // Реальный ask с ожиданием стрима — глобальный таймаут теста (90с) тесен
    // при cold-start модели, поднимаем локально (как в соседних tiers-тестах).
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    // Свой новый чат — не зависим от чужого состояния/истории на аккаунте тарифа.
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    await chat.attachments.attach(VISION_IMAGE_FILE);
    await chat.attachments.waitUploaded(VISION_IMAGE_FILE_NAME);

    const ask = chat.composer.waitForAskResponse(60_000);
    await chat.composer.send(
      "Какой основной цвет на приложенной картинке? Ответь одним словом на русском.",
    );
    const response = await ask;
    expect(
      response.ok(),
      `POST …/llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();
    // Композер возвращается в состояние send после окончания стриминга.
    await expect(chat.composer.sendState()).toBeVisible({ timeout: 60_000 });

    const reply = (await chat.messages.last().innerText()).trim().toLowerCase();
    expect(
      reply.length,
      "ответ ассистента не должен быть пустым",
    ).toBeGreaterThan(0);
    const mentionsRed = RED_HINTS.some((hint) => reply.includes(hint));
    expect(
      mentionsRed,
      `ответ модели должен упоминать красный цвет (модель должна реально видеть картинку): «${reply}»`,
    ).toBeTruthy();
  });
});

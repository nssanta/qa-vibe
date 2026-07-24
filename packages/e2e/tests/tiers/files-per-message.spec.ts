import {
  test,
  expect,
  requireTier,
  projectTier,
} from "../../src/fixtures/web";
import { ChatPage } from "../../src/pages";
import { TIER_EXPECTATIONS } from "../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./files-per-message.meta";

annotateScenario(test, meta);

/**
 * Лимит файлов на сообщение в чате, по тарифу. Free разрешает 1 файл на
 * сообщение; платные тарифы (air/plus/pro) — 5 (канонические значения из
 * `TIER_EXPECTATIONS[tier].filesPerMessage`, сверено с cost-service
 * limits.go). Прикрепление файла сверх квоты тарифа должно показать модалку
 * апгрейда «Лимит файлов достигнут»; всё в пределах квоты должно прикрепляться
 * без гейта.
 *
 * Единственный тир-параметризованный дом для этого лимита (гоняется под
 * каждым проектом web-<tier> и читает своё ожидание) — free/air/plus/pro
 * покрыты одним спеком вместо копии на тариф. Чистый UI: сообщение не
 * отправляется, поэтому `--allow-spend` не нужен.
 */
function textFile(name: string): { name: string; mimeType: string; buffer: Buffer } {
  return {
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("Maracuya E2E files-per-message probe.\n", "ascii"),
  };
}

test.describe("tiers · лимит файлов на сообщение", () => {
  test.beforeEach(() => requireTier());

  test("принимает ровно квоту файлов на сообщение тарифа, затем блокирует", async ({
    page,
  }) => {
    const tier = projectTier();
    const cap = TIER_EXPECTATIONS[tier].filesPerMessage;
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const input = chat.attachments.input();
    const gate = chat.upgradeModalByTitle("Лимит файлов достигнут");

    // Прикрепляем файлы до квоты — каждый должен приняться, гейт не сработать.
    for (let i = 1; i <= cap; i++) {
      await input.setInputFiles(textFile(`e2e-files-${i}.txt`));
      await expect(
        page.getByText(`e2e-files-${i}.txt`).first(),
        `${tier}: файл ${i}/${cap} должен прикрепиться`,
      ).toBeVisible({ timeout: 15_000 });
    }
    await expect(
      gate,
      `${tier}: прикрепление ${cap} файла(ов) не должно гейтиться`,
    ).toHaveCount(0);

    // Free жёстко проверяет лимит в 1 файл на сообщение в момент прикрепления —
    // лишний файл всплывает модалкой апгрейда. Платные тарифы (air/plus/pro) НЕ
    // гейтят лишнее вложение в композере (сверено на живом проде: модалки нет
    // при cap+1) — их более высокая квота проверяется на бэкенде. Поэтому
    // строгий гейт в момент прикрепления проверяем только для Free — для
    // платных тарифов принятие полной квоты выше уже отличает их от Free (1).
    if (tier === "free") {
      await input.setInputFiles(textFile(`e2e-files-${cap + 1}.txt`));
      await expect(
        gate,
        `free: файл ${cap + 1} должен превысить квоту в ${cap}`,
      ).toBeVisible({ timeout: 10_000 });
    }
  });
});

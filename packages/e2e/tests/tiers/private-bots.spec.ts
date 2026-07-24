import {
  test,
  expect,
  requireTier,
  projectTier,
} from "../../src/fixtures/web";
import { ChatPage, AgentsPanel } from "../../src/pages";
import { TIER_EXPECTATIONS } from "../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./private-bots.meta";

annotateScenario(test, meta);

/**
 * Приватные (личные) агенты по тарифу. `TIER_EXPECTATIONS[tier].privateBotsAllowed`
 * — false для free и true для air/plus/pro (cost-service limits.go) — это
 * единственная возможность, отличающая air от free, поэтому проверяется на
 * каждом тарифе: платные должны открывать форму создания агента, free — не
 * должен до неё добраться (пункт скрыт либо клик по нему гейтится
 * апгрейд-модалкой вместо формы).
 *
 * Чистый UI — агент никогда не сохраняется (бот не создаётся, инференс не
 * запускается), поэтому `--allow-spend` не нужен. Селекторы диалога создания
 * агента переиспользуют `AgentsPanel` (см. `tests/web/auth/agents/agent-crud.spec.ts`).
 */
test.describe("tiers · приватные агенты", () => {
  test.beforeEach(() => requireTier());

  test("форма создания агента доступна ровно на тарифах, разрешающих приватных агентов", async ({
    page,
  }) => {
    const tier = projectTier();
    const allowed = TIER_EXPECTATIONS[tier].privateBotsAllowed;
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const agents = new AgentsPanel(page);
    await agents.open();
    const newBtn = agents.newAgentButton();

    if (allowed) {
      // air/plus/pro: пункт есть и открывает настоящую форму создания.
      await expect(
        newBtn,
        `${tier} должен предлагать пункт «Новый агент»`,
      ).toBeVisible({ timeout: 15_000 });
      await newBtn.click();
      await expect(
        agents.dialog(),
        `${tier} должен открывать диалог создания агента`,
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        agents.nameInput(),
        `${tier} должен давать доступ к форме создания агента`,
      ).toBeVisible({ timeout: 10_000 });
      // Не сохраняем — не оставляем агента после себя.
      await page.keyboard.press("Escape");
      return;
    }

    // free: приватные агенты запрещены. Либо пункт отсутствует вовсе, либо
    // клик по нему всплывает гейтом апгрейда вместо формы создания — поле
    // имени не должно стать доступным ни в каком случае.
    if ((await newBtn.count()) === 0) return; // гейт скрытием пункта
    await newBtn.click();
    await expect(
      agents.nameInput(),
      "free не должен получать доступ к форме создания приватного агента",
    ).toHaveCount(0, { timeout: 5_000 });
  });
});

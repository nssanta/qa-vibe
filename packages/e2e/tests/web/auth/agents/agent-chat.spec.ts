import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { ChatPage, AgentsPanel } from "../../../../src/pages";
import { flags } from "../../../../src/config";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayAgents } from "./cleanupAgents";
import { meta } from "./agent-chat.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-chat-";
const SYSTEM_PROMPT = "Отвечай всегда одним словом: КВАК";

test.describe("web · агенты · чат с системным промптом", () => {
  test.beforeEach(() => requireUserAuth());
  // Дев-стенд изредка «холодно» отвечает на самую первую навигацию свежего
  // контекста дольше дефолтных 30с — расширяем бюджет только для навигации.
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
  });

  test.afterAll(async ({ browser }, testInfo) => {
    // Дев-стенд бывает заметно медленным — дефолтного бюджета хука (45с)
    // может не хватить на навигацию + удаление.
    testInfo.setTimeout(120_000);
    // Сеть безопасности: даже если тест упал до собственного шага удаления —
    // не оставляем агента на dev-стенде.
    await cleanupStrayAgents(browser, NAME_PREFIX);
  });

  test("приватный агент с системным промптом отвечает согласно ему", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const agents = new AgentsPanel(page);
    await agents.open();

    const agentName = `${NAME_PREFIX}${Date.now()}`;
    await agents.openCreateDialog();
    await agents.fillBasics(agentName, SYSTEM_PROMPT);
    await agents.selectProviderAndModel("Maracuya", /Air/i);

    // «Создать чат»: сохраняет агента И сразу создаёт с ним чат — в отличие
    // от «Сохранить», диалог после этого действительно закрывается.
    await agents.saveAndStartChat();
    await expect(agents.dialog()).toBeHidden({ timeout: 15_000 });

    await chat.waitReady();
    const askResponse = chat.composer.waitForAskResponse();
    await chat.composer.send("Как дела?");
    const response = await askResponse;
    expect(
      response.ok(),
      `POST .../llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();

    await expect(page.locator('[data-state="send"]')).toBeVisible({
      timeout: 60_000,
    });
    const replyText = await chat.messages.last().innerText();
    expect(
      replyText,
      "ответ ассистента должен нести след системного промпта агента (слово КВАК)",
    ).toContain("КВАК");

    // ── cleanup: удаляем тестового агента ──
    await agents.open();
    await agents.deleteAgent(agentName);
    await expect(agents.row(agentName)).toHaveCount(0, { timeout: 15_000 });
  });
});

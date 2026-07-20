import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { ChatPage, AgentsPanel } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { storageState } from "../../../../src/config";
import { capabilities } from "../../../../src/capabilities";
import { cleanupStrayAgents } from "./cleanupAgents";
import { meta } from "./agent-pin-search.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-pinsearch-";

// Общий приватный агент для всех тестов этого файла — создаётся один раз
// (economит время: pin/поиск/попап-редактирования проверяются на одном и том
// же агенте), удаляется один раз в конце. `beforeAll` не получает фикстуру
// `page` (она тестового, не воркерного скоупа) — поднимаем свой контекст с
// тем же storageState, что и проект web-auth.
let sharedAgentName = "";

test.describe("web · агенты · pin / поиск / попапы", () => {
  test.beforeEach(() => requireUserAuth());
  // Дев-стенд изредка «холодно» отвечает на самую первую навигацию свежего
  // контекста дольше дефолтных 30с — расширяем бюджет только для навигации.
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
  });

  test.beforeAll(async ({ browser }, testInfo) => {
    // Дев-стенд бывает заметно медленным — дефолтного бюджета хука (45с)
    // может не хватить на навигацию + создание агента.
    testInfo.setTimeout(120_000);
    if (!capabilities().userAuth) return; // beforeEach всё равно скипнет тесты
    sharedAgentName = `${NAME_PREFIX}${Date.now()}`;
    const context = await browser.newContext({
      storageState: storageState.user,
    });
    try {
      const page = await context.newPage();
      const chat = new ChatPage(page);
      await chat.open();
      await chat.waitReady();
      const agents = new AgentsPanel(page);
      await agents.open();
      await agents.openCreateDialog();
      await agents.fillBasics(sharedAgentName);
      await agents.selectProviderAndModel("Maracuya", /Air/i);
      await agents.save();
      await expect(agents.saveSuccessToast()).toBeVisible({ timeout: 15_000 });
      await agents.closeDialog();
    } finally {
      await context.close();
    }
  });

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayAgents(browser, NAME_PREFIX);
  });

  test("публичные/системные агенты видны в списке даже без собственных", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const agents = new AgentsPanel(page);
    await agents.open();

    // «Чужие» строки — не наш общий тестовый агент этого файла (и не другие
    // qa-e2e-* агенты, которые могли остаться от соседних спеков).
    const foreignRows = agents.rows().filter({ hasNotText: "qa-e2e-" });
    const count = await foreignRows.count();
    test.skip(
      count === 0,
      "НАХОДКА: на этом dev-стенде на момент прогона нет ни одного публичного/" +
        "системного агента — список вкладки «Агенты» без своих агентов пуст. " +
        "Проверить утверждение чек-листа нечем, см. отчёт прогона.",
    );
    expect(count).toBeGreaterThan(0);
  });

  test("popup информации публичного/системного агента открывается", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const agents = new AgentsPanel(page);
    await agents.open();

    const foreignRows = agents.rows().filter({ hasNotText: "qa-e2e-" });
    const count = await foreignRows.count();
    test.skip(
      count === 0,
      "НАХОДКА: нет публичных/системных агентов на стенде — проверить нечем, см. отчёт прогона.",
    );

    const name = (await foreignRows.first().innerText()).trim();
    await foreignRows.first().click();

    // Приватному агенту клик по строке открыл бы редактирование, а не попап
    // информации — на случай, если «чужая» строка неожиданно окажется чьим-то
    // приватным агентом (не нашим qa-e2e-), не фейлим тест молча, а поясняем.
    const openedEditInstead = await agents
      .dialog()
      .isVisible({ timeout: 5_000 })
      .catch(() => false);
    test.skip(
      openedEditInstead,
      `первая найденная "чужая" строка ("${name}") открыла редактирование, а не попап информации — значит это приватный агент, а не публичный/системный`,
    );

    await expect(agents.infoPopup()).toBeVisible({ timeout: 10_000 });
    await expect(agents.infoPopup()).toContainText(name);
    await agents.closeInfoPopup();
    await expect(agents.infoPopup()).toHaveCount(0);
  });

  test("закрепление и открепление агента", async ({ page }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const agents = new AgentsPanel(page);
    await agents.open();
    await expect(agents.row(sharedAgentName)).toBeVisible({ timeout: 15_000 });

    expect(
      await agents.isPinned(sharedAgentName),
      "свежесозданный агент не должен быть закреплён",
    ).toBe(false);

    await agents.togglePin(sharedAgentName);
    await expect(async () => {
      expect(await agents.isPinned(sharedAgentName)).toBe(true);
    }).toPass({ timeout: 10_000 });

    // Возвращаем в исходное состояние — не влияем на другие тесты файла.
    await agents.togglePin(sharedAgentName);
    await expect(async () => {
      expect(await agents.isPinned(sharedAgentName)).toBe(false);
    }).toPass({ timeout: 10_000 });
  });

  test("поиск агента по имени", async ({ page }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const agents = new AgentsPanel(page);
    await agents.open();
    await expect(agents.row(sharedAgentName)).toBeVisible({ timeout: 15_000 });

    await agents.search(sharedAgentName.slice(0, 18));
    await expect(agents.row(sharedAgentName)).toBeVisible({ timeout: 10_000 });

    // НАЙДЕННЫЙ БАГ (воспроизведён детерминированно, не флейк дев-стенда):
    // сетевой запрос отрабатывает корректно —
    // GET .../bots/list?...&search=<строка> за <1с возвращает
    // {"bots":[],"pagination":{"total_count":0,...}} — но вкладка «Агенты»
    // после этого зависает в состоянии загрузки (SceletonChats, .mc-srow
    // count 0) и НИКОГДА не показывает пустое состояние «Ничего не найдено»
    // (chat-sidebar.tsx: `!isBotsLoading && agentSearchQuery && filteredBots
    // .length === 0` — похоже, `isBotsLoading` не сбрасывается в false).
    // Сеть при этом продолжает слать чередующиеся запросы (то с ?search=,
    // то без) — похоже на цикл в эффекте пагинации/поиска ботов. Аналогичный
    // сценарий на вкладке «Чаты» (chat-list/search.spec.ts) работает корректно
    // — баг специфичен для вкладки «Агенты».
    await agents.search("qa-e2e-заведомо-несуществующий-агент-000");
    test.fixme(
      true,
      "БАГ: поиск агента с нулевым результатом вешает вкладку «Агенты» в вечной " +
        "загрузке (SceletonChats) вместо показа «Ничего не найдено» — API " +
        "отвечает корректно за <1с, проблема на фронте (chat-sidebar.tsx, эффект " +
        "фетча ботов). См. комментарий выше.",
    );
  });

  test("popup редактирования приватного агента открывается", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const agents = new AgentsPanel(page);
    await agents.open();
    await expect(agents.row(sharedAgentName)).toBeVisible({ timeout: 15_000 });

    await agents.row(sharedAgentName).click();
    await expect(agents.dialog()).toBeVisible({ timeout: 10_000 });
    await expect(agents.nameInput()).toHaveValue(sharedAgentName, {
      timeout: 10_000,
    });
    await agents.closeDialog();
    await expect(agents.dialog()).toBeHidden({ timeout: 10_000 });
  });
});

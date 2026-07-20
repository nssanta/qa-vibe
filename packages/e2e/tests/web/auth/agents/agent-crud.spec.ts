import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { ChatPage, AgentsPanel } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayAgents } from "./cleanupAgents";
import { meta } from "./agent-crud.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-crud-";
const SYSTEM_PROMPT = "Отвечай всегда одним словом: КВАК";

// Serial: тесты этого файла — последовательные шаги ОДНОГО сценария (create →
// edit → delete) над одним и тем же агентом; каждый тест получает свежую
// `page` (сессия та же, storageState общий), но опирается на данные, которые
// оставил предыдущий шаг.
test.describe.serial("web · агенты · CRUD", () => {
  test.beforeEach(() => requireUserAuth());
  // Дев-стенд изредка «холодно» отвечает на самую первую навигацию свежего
  // контекста дольше дефолтных 30с (не наша логика — инфраструктурная
  // задержка) — расширяем бюджет только для навигации, не трогая
  // playwright.config.ts.
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
  });

  const agentName = `${NAME_PREFIX}${Date.now()}`;

  test.afterAll(async ({ browser }, testInfo) => {
    // Дев-стенд бывает заметно медленным (единичные шаги — по 15-30с) —
    // дефолтного бюджета хука (45с) может не хватить на навигацию + удаление.
    testInfo.setTimeout(120_000);
    // Сеть безопасности: если какой-то шаг упал до своего удаления, подчищаем.
    await cleanupStrayAgents(browser, NAME_PREFIX);
  });

  test("создание агента: имя, системный промпт, дешёвая модель Air, дефолтная температура", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const agents = new AgentsPanel(page);
    await agents.open();

    await agents.openCreateDialog();
    await agents.fillBasics(agentName, SYSTEM_PROMPT);
    // Провайдер «Maracuya» → модель «Maracuya Air»: самая дешёвая доступная
    // модель на дев-стенде (0,0001 ₽ за 1000 токенов на вход), буквально
    // содержит «Air» в названии — сверено живым прогоном против дев-стенда.
    await agents.selectProviderAndModel("Maracuya", /Air/i);
    // Температуру намеренно не трогаем — остаётся дефолт формы (0.5).

    await agents.save();
    await expect(
      agents.saveSuccessToast(),
      "после «Сохранить» должен появиться тост об успехе",
    ).toBeVisible({ timeout: 15_000 });

    // ВАЖНО (реальное поведение CreateAgent.handleSubmit): «Сохранить» не
    // закрывает диалог сам — закрываем явно.
    await agents.closeDialog();
    await expect(agents.dialog()).toBeHidden({ timeout: 10_000 });

    await expect(
      agents.row(agentName),
      "созданный агент должен появиться строкой в списке вкладки «Агенты»",
    ).toBeVisible({ timeout: 15_000 });
  });

  test("редактирование агента: правка системного промпта сохраняется", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const agents = new AgentsPanel(page);
    await agents.open();
    await expect(agents.row(agentName)).toBeVisible({ timeout: 15_000 });

    // Клик по строке приватного агента открывает РЕДАКТИРОВАНИЕ (CreateAgent
    // с bot) — не попап информации, см. докстринг AgentsPanel.
    await agents.row(agentName).click();
    await expect(agents.dialog()).toBeVisible({ timeout: 10_000 });

    // Имя подтягивается из пропа сразу, а системный промпт — отдельным async
    // запросом (getBot) уже ПОСЛЕ маунта диалога (CreateAgent.tsx: поле
    // systemPrompt инициализируется пустой строкой и заполняется только в
    // then() этого запроса). Если начать печатать раньше, чем он отработает,
    // асинхронный setSystemPrompt(fullBot.system_prompt) молча затирает уже
    // введённый текст обратно на старое значение — поймано живым прогоном
    // (реопен показывал СТАРЫЙ промпт: гонка, а не баг сохранения). Поэтому
    // дожидаемся гидратации именно этого поля (по старому значению) ПЕРЕД
    // тем, как его перезаписывать.
    await expect(agents.nameInput()).toHaveValue(agentName, {
      timeout: 10_000,
    });
    await expect(agents.systemPromptInput()).toHaveValue(SYSTEM_PROMPT, {
      timeout: 15_000,
    });
    const updatedPrompt = `${SYSTEM_PROMPT} (обновлено QA)`;
    await agents.systemPromptInput().fill(updatedPrompt);

    await agents.save();
    await expect(
      agents.updateSuccessToast(),
      "после «Сохранить» правок должен появиться тост об успешном изменении",
    ).toBeVisible({ timeout: 15_000 });
    await agents.closeDialog();
    await expect(agents.dialog()).toBeHidden({ timeout: 10_000 });

    // Переоткрываем — правка должна быть видна (реально сохранилась на бэке).
    await agents.row(agentName).click();
    await expect(agents.dialog()).toBeVisible({ timeout: 10_000 });
    await expect(agents.systemPromptInput()).toHaveValue(updatedPrompt, {
      timeout: 15_000,
    });
    await agents.closeDialog();
    await expect(agents.dialog()).toBeHidden({ timeout: 10_000 });
  });

  // Поле «описание» (short_description/description) в форме CreateAgent
  // объявлено в состоянии компонента (briefDescription/description,
  // maracuya_web/src/components/ChatPage/new/CreateAgent.tsx: `useState`
  // на строках ~360-368 и отправка в payload на ~1037-1042), но НИ ОДИН
  // input/textarea для него в JSX не отрисован — изменить описание через UI
  // физически нельзя. Поэтому чек-листовый пункт «отредактировать (сменить
  // описание)» реализован выше через системный промпт (единственное реально
  // редактируемое текстовое поле), а это — цитата находки, а не выдумка.
  test.fixme("поле «описание» агента редактируется через форму CreateAgent — такого поля в форме нет (briefDescription/description есть в state, но не в JSX)", () => {});

  test("удаление агента: пропадает из списка вкладки «Агенты» и из переключателя агента в чате", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const agents = new AgentsPanel(page);
    await agents.open();
    await expect(agents.row(agentName)).toBeVisible({ timeout: 15_000 });

    await agents.deleteAgent(agentName);
    await expect(
      agents.row(agentName),
      "агент должен пропасть из списка вкладки «Агенты» после удаления",
    ).toHaveCount(0, { timeout: 15_000 });

    // Тот же список бэкендом отдаётся и переключателю модели/агента в шапке
    // чата (ChatAgentSwitcher) — проверяем, что удалённый агент не всплывает
    // и там (это и есть «после удаления агента удаляется и в чате»).
    await chat.modelSwitcher.open();
    await expect(chat.modelSwitcher.dialog()).toBeVisible({ timeout: 10_000 });
    await expect(
      chat.modelSwitcher.option(agentName),
      "удалённый агент не должен оставаться опцией в диалоге «Change chat agent»",
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  });
});

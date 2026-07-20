import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { cleanupStrayChats } from "./cleanupChats";
import { meta } from "./chat-rename.meta";

annotateScenario(test, meta);

const NAME_PREFIX = "qa-e2e-rename-";

// Serial: второй тест (reload) переиспользует чат и новое имя, заданные
// первым тестом (переименование) — порядок важен.
let renamedName = "";

test.describe.serial("web · список чатов · переименование чата", () => {
  test.beforeEach(() => requireUserAuth());

  test.afterAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(120_000);
    await cleanupStrayChats(browser, NAME_PREFIX);
  });

  test("переименование через меню обновляет заголовок чата в сайдбаре", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    // Реальный ask-запрос — глобальный таймаут теста (45с) тесен; поднимаем локально.
    test.setTimeout(90_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    // Отправляем короткое сообщение, чтобы чат получил название и закрепился
    // в списке сайдбара (свежесозданный чат без сообщений не показывается
    // как отдельная строка со стабильным заголовком).
    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: ок");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Адресуем СВОЙ чат через `is-active` (ChatItem.tsx), а не через позицию
    // «первая строка списка» или текст авто-заголовка: на живом dev-стенде
    // список пересортировывается по активности, и параллельная активность на
    // аккаунте (см. правила задачи — другой агент/сессия) может увести чат с
    // позиции 0 или совпасть по умолчальному заголовку с чужим чатом раньше,
    // чем прилетит сгенерированное имя нашего (живой прогон это подтвердил —
    // «первая строка» дала чужой чат «Подтверждение согласия»).
    const originalTitle = (
      await chat.sidebar.activeChatRow().innerText()
    ).trim();
    expect(originalTitle.length).toBeGreaterThan(0);

    renamedName = `${NAME_PREFIX}${Date.now()}`;

    await chat.sidebar.startRenameActiveChat();
    const input = chat.sidebar.renameInput();
    await expect(input).toBeVisible({ timeout: 10_000 });
    // НАХОДКА (живой прогон против dev, 2026-07-19): сразу после ответа
    // ассистента строка сайдбара уже показывает "New chat" — но это
    // ФРОНТЕНДОВЫЙ fallback для пустого `chat.topic` (ChatItem.tsx:
    // `{chat.topic || "New chat"}`), а бэкендовая генерация темы ещё не
    // прилетела. Инлайн-инпут переименования (`handleRenameClick` →
    // `setRenameValue(chat.topic)`) предзаполняется СЫРЫМ `chat.topic`, а не
    // отображаемым fallback-текстом — поэтому в этот момент поле открывается
    // ПУСТЫМ, а не со значением "New chat", как можно было бы ожидать по
    // отображаемому заголовку строки. Не баг (поведение воспроизводимо и
    // объяснимо), но тест не должен требовать точного совпадения — проверяем
    // лишь то, что предзаполненное значение — это ЛИБО отображаемый
    // заголовок, ЛИБО пустая строка (ещё не сгенерированная тема).
    const prefilled = await input.inputValue();
    expect(
      prefilled === originalTitle || prefilled === "",
      `предзаполненное значение инпута переименования ("${prefilled}") должно быть либо отображаемым заголовком строки ("${originalTitle}"), либо пустой строкой (тема ещё не сгенерирована бэкендом)`,
    ).toBeTruthy();

    await input.fill(renamedName);
    await input.press("Enter");

    await expect(
      page.getByText("Чат переименован", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(chat.sidebar.chatRow(renamedName)).toBeVisible({
      timeout: 10_000,
    });
    // Старое название для этой строки больше не отображается.
    await expect(chat.sidebar.renameInput()).toHaveCount(0);
  });

  test("новое название сохраняется после reload", async ({ page }) => {
    test.skip(!renamedName, "предыдущий тест не создал переименованный чат");

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    await expect(chat.sidebar.chatRow(renamedName)).toBeVisible({
      timeout: 15_000,
    });

    await page.reload();
    await chat.waitReady();

    await expect(chat.sidebar.chatRow(renamedName)).toBeVisible({
      timeout: 15_000,
    });
  });
});

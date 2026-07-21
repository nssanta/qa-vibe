import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./search.meta";

annotateScenario(test, meta);

test.describe("web · поиск по чатам (гость)", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("клик по переключателю раскрывает поле поиска и фокусирует его", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await app.sidebarSearchToggle().click();
    await expect(app.sidebarSearchInput()).toBeVisible();
    await expect(app.sidebarSearchInput()).toBeFocused();
  });

  test("ввод текста в поиск не ломает интерфейс", async ({ page }) => {
    const app = new WebApp(page);
    await app.sidebarSearchToggle().click();
    await app.sidebarSearchInput().fill("несуществующий чат xyz");
    await expect(app.sidebarSearchInput()).toHaveValue(
      "несуществующий чат xyz",
    );
    // Поиск РЕАЛЬНО отработал: по несуществующему запросу у гостя 0 строк чатов
    // и показано пустое состояние «Ничего не найдено» (а не просто «текст введён»).
    await expect(app.chat.sidebar.chatRows()).toHaveCount(0);
    await expect(app.chat.sidebar.noChatSearchResults()).toBeVisible();
    // Композер остаётся рабочим независимо от результатов поиска.
    await expect(app.composer()).toBeVisible();
    await expect(app.composer()).toBeEditable();
  });

  test("повторный клик закрывает и очищает поиск", async ({ page }) => {
    const app = new WebApp(page);
    await app.sidebarSearchToggle().click();
    await app.sidebarSearchInput().fill("тест");
    await expect(app.sidebarSearchInput()).toHaveValue("тест");

    await app.sidebarSearchToggle().click();
    await expect(app.sidebarSearchInput()).toHaveValue("");

    // «Новый чат» снова доступен и кликабелен после закрытия поиска.
    await app.newChatButton().click();
    await expect(app.composer()).toBeVisible();
  });
});

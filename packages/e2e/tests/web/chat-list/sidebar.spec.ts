import { test, expect } from "../../../src/fixtures/web";
import { WebApp } from "../../../src/selectors/web";
import { annotateScenario } from "../../../src/fixtures/scenario";
import { meta } from "./sidebar.meta";

annotateScenario(test, meta);

test.describe("web · сайдбар списка чатов (гость)", () => {
  test.beforeEach(async ({ page }) => {
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test("сайдбар развёрнут по умолчанию с основными элементами", async ({
    page,
  }) => {
    const app = new WebApp(page);
    await expect(app.settingsButton()).toBeVisible();
    await expect(app.newChatButton()).toBeVisible();
    for (const tab of ["Чаты", "Агенты", "Папки"] as const) {
      await expect(app.sidebarTab(tab)).toBeVisible();
    }
  });

  test("вкладки переключаются и помечают активную (URL ?tab=)", async ({
    page,
  }) => {
    const app = new WebApp(page);
    for (const tab of ["Агенты", "Папки", "Чаты"] as const) {
      await app.sidebarTab(tab).click();
      await expect(app.sidebarTab(tab)).toBeVisible();
      // Активность отражается в URL (см. Sidebar.isTabActive); poll — на случай
      // асинхронного обновления роутера после клика.
      await expect
        .poll(() => app.isSidebarTabActive(tab), {
          message: `вкладка «${tab}» должна стать активной (URL ?tab=) после клика`,
        })
        .toBe(true);

      for (const other of ["Чаты", "Агенты", "Папки"] as const) {
        if (other === tab) continue;
        expect(
          await app.isSidebarTabActive(other),
          `вкладка «${other}» не должна быть активной, пока активна «${tab}»`,
        ).toBe(false);
      }
    }
  });

  test.fixme("клик по rail-переключателю сворачивает/разворачивает сайдбар", async ({
    page,
  }) => {
    // Известный дефект в maracuya_web (на момент написания теста): в развёрнутом
    // состоянии колбэк сворачивания (`onToggle`) не подключён в SideBarHeader —
    // проп прокидывается из ChatSidebar (chat-sidebar.tsx), но SideBarHeader его
    // не деструктурирует и нигде не вызывает. Сама rail-панель (CollapsedSidebar,
    // кнопка с data-tooltip-id="OpenSidebar-tooltip") в развёрнутом состоянии
    // скрыта за pointer-events:none (ChatPage/index.tsx), поэтому кликнуть по ней
    // невозможно, пока сайдбар не свёрнут — а свернуть его сейчас нечем.
    // Тест описывает ожидаемое поведение на будущее, когда это будет починено.
    const app = new WebApp(page);
    const initialWidth = await app
      .sidebarShell()
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(initialWidth).toBeGreaterThan(64);

    await app.sidebarCollapsedRailToggle().click();
    await expect
      .poll(() =>
        app.sidebarShell().evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBeLessThanOrEqual(64);
  });
});

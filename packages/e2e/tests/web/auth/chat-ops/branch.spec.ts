import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./branch.meta";

annotateScenario(test, meta);

test.describe("web · chat-ops · ветка чата из сообщения", () => {
  test.beforeEach(() => requireUserAuth());

  // ЗАБЛОКИРОВАНО во фронте (maracuya_web,
  // src/components/ChatPage/new/MoreActionsModal.tsx): JSX-блок пункта
  // «Ветка в новом чате» целиком закомментирован —
  //
  //   {/* {onNewBranch && (
  //     <>
  //       <div className={itemCls} onClick={() => { onNewBranch(); setIsMore(false); }}>
  //         {t("newBranch")}
  //         <ForkIcon className={iconCls} stroke="var(--icon-color)" />
  //       </div>
  //       <div className={dividerCls} />
  //     </>
  //   )} */}
  //
  // при этом проп onNewBranch по-прежнему прокидывается сквозь
  // MessageBubble → MessageActions → MoreActionsModal (мёртвый проп).
  // Живой прогон против dev (2026-07-17): меню «Ещё» на ответе ассистента
  // показывает только «Ответить» / «Редактировать» / «Удалить» — пункта
  // ветки нет. Тест описывает ожидаемое поведение на будущее, когда пункт
  // будет раскомментирован.
  test.fixme("создание новой ветки чата из сообщения через «Ещё» → «Ветка в новом чате»", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    const chatTitleBefore = await chat.sidebar
      .chatItem(/.+/)
      .first()
      .innerText();

    const assistantMessage = chat.messages.last();
    await chat.messages.actionButton("Ещё", assistantMessage).click();
    await chat.messages.moreMenuItem("Ветка в новом чате").click();

    // Ожидание (пока не реализовано): открывается новый чат-ветка,
    // название которого подтягивается от исходного чата.
    await expect(page).toHaveURL(/\/chat\/[a-f0-9-]+/);
    const newChatTitle = await chat.sidebar.chatItem(/.+/).first().innerText();
    expect(newChatTitle).toContain(chatTitleBefore);
  });
});

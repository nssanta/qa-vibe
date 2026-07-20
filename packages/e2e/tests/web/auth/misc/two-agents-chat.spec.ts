import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { flags } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./two-agents-chat.meta";

annotateScenario(test, meta);

test.describe("web · misc · чат с двумя агентами", () => {
  test.beforeEach(() => requireUserAuth());

  // ЗАБЛОКИРОВАНО во фронте (maracuya_web, ветка dev): выбор бота для чата
  // принудительно ограничен ОДНИМ агентом на ВСЕХ трёх поверхностях выбора,
  // хотя тип данных и ask-контракт — массив (`Conversation.bots: Bot[]`,
  // ask-payload `query_for_bots: BotQuery[]`, см. src/store/message/types.ts:74,169,390),
  // а рендер уже умеет разводить несколько `pendingBots` на одно сообщение
  // (MessagesArea.tsx:988-991).
  //
  //   1. src/components/ChatPage/new/CreateChat.tsx (toggleBotSelection, ~250-267):
  //        // Если выбран 1 агент и пытаемся добавить нового — блокируем
  //        if (prev.length >= 1) {
  //          return prev; // не добавляем нового
  //        }
  //
  //   2. src/components/ChatPage/new/EditChat.tsx (handleBotSelectAndSave, ~429-443):
  //        // Если бот уже выбран — удаляем его
  //        // Заменяем ранее выбранного агента на нового
  //        setSelectedBotIds([bot.id]);
  //        void handleSave([bot], [bot.id]);
  //
  //   3. src/components/ChatPage/new/ChatAgentSwitcher.tsx (handleSelectBot, ~363-412):
  //        await updateConversation(chat.conversation_id, { bots: [bot] });
  //        setSelectedBotIdsForConversation(chat.conversation_id, [bot.id]);
  //        ...
  //        onClose(); // свитчер закрывается сразу после выбора ОДНОГО бота
  //
  // Живой просмотр кода (2026-07-19) подтверждает: ни в одном из трёх мест нет
  // чекбокс-подобного накопления выбора — каждый клик по боту либо схлопывает
  // selectedBotIds до массива из одного элемента, либо (в CreateChat) явно
  // отклоняет добавление второго. Тест описывает ожидаемое поведение на
  // будущее, когда мультивыбор появится на одной из этих поверхностей.
  test.fixme("чат с двумя агентами: один вопрос — два ответа (по одному от каждого бота)", async ({
    page,
  }) => {
    test.skip(
      !flags.allowChat,
      "нужен профиль с разрешённой тратой (QA_ENV=dev)",
    );
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    // Гипотетический мультивыбор через свитчер: выбираем первого бота,
    // затем (когда мультивыбор появится) второго — БЕЗ закрытия свитчера
    // между кликами.
    await chat.modelSwitcher.open();
    await expect(chat.modelSwitcher.dialog()).toBeVisible();
    const options = chat.modelSwitcher.options();
    await options.nth(0).click();
    // Сейчас этот клик закрывает свитчер (onClose() в handleSelectBot) —
    // при мультивыборе он должен оставаться открытым для выбора второго.
    await expect(chat.modelSwitcher.dialog()).toBeVisible();
    await options.nth(1).click();
    await expect(chat.modelSwitcher.dialog()).toBeHidden({
      timeout: 10_000,
    });

    const messageCountBefore = await chat.messages.containers().count();
    const ask = chat.composer.waitForAskResponse();
    await chat.composer.send("Ответь одним словом: тест");
    await ask;
    await expect(chat.composer.generatingState()).toHaveCount(0, {
      timeout: 30_000,
    });

    // Ожидание (пока не реализовано): один вопрос пользователя + два
    // ответа — по одному от каждого выбранного бота.
    await expect(chat.messages.containers()).toHaveCount(
      messageCountBefore + 3,
    );
  });
});

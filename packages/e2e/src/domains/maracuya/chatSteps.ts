// maracuya-доменное — не ядро; для другого продукта — свой domain-пакет.
//
// Исполнители шаблонных шагов, специфичных для чата/агентов maracuya
// (перенесены из `templates/registry.ts` без изменения логики, задача #46,
// орг. изоляция maracuya-специфики от ядра e2e-пакета): ходят через
// page-object'ы `ChatPage`/`AgentsPanel`, завязанные на конкретный UI фронта
// maracuya (композер, сайдбар, панель агентов). `templates/registry.ts`
// остаётся ядром: сам исполняет core-шаги, а для типов шагов ниже —
// делегирует сюда, в `executeMaracuyaChatStep`.

import { expect, type Page } from "@playwright/test";
import type { Step } from "@qa/catalog";
import { ChatPage } from "../../pages/ChatPage";
import { AgentsPanel } from "../../pages/components/AgentsPanel";
import { timeouts, env } from "../../config";
import type { StepContext } from "../../templates/registry";

/**
 * Провайдер моделей по умолчанию для шага `create_agent`. Схема шага не
 * содержит отдельного поля «провайдер» (только `model`) — на дев-стенде
 * единственный реально используемый провайдер моделей агента «Maracuya» (см.
 * `agent-crud.spec.ts`/`agent-chat.spec.ts`), поэтому он остаётся дефолтом,
 * но настраивается через `E2E_AGENT_PROVIDER` — на другой целевой площадке
 * имя провайдера может быть другим.
 */
const DEFAULT_AGENT_PROVIDER = env("E2E_AGENT_PROVIDER", "Maracuya");

/**
 * Экранирует спецсимволы регулярного выражения — превращает произвольную
 * строку в буквальный паттерн (используется для регистронезависимого поиска
 * названия модели по подстроке в `create_agent`).
 *
 * @param value Произвольная строка (например `step.model`).
 * @returns Строка, безопасная для использования внутри `new RegExp(...)`.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Типы шагов чата/агентов maracuya, исполняемые этим доменным модулем. */
type MaracuyaChatStepType =
  | "chat_ask"
  | "chat_expect_reply"
  | "select_model"
  | "rename_chat"
  | "delete_chat"
  | "regenerate"
  | "reply_message"
  | "delete_message"
  | "create_agent"
  | "delete_agent";

/** Шаг из белого списка, сузенный до подмножества чата/агентов maracuya. */
export type MaracuyaChatStep = Extract<Step, { type: MaracuyaChatStepType }>;

/**
 * Исполняет один maracuya-доменный шаг чата/агентов (см. `MaracuyaChatStep`).
 * Вызывается из `templates/registry.ts` — там же общий контракт параметров
 * (`page`, `step`, `ctx`) и докстринг `StepContext`.
 *
 * @param page Playwright-страница (проект web-guest, baseURL = веб-фронт).
 * @param step Валидный шаг из белого списка (один из MaracuyaChatStepType).
 * @param ctx  Контекст исполнения сценария (не используется ни одним из этих
 *   шагов на сегодня, но принимается для единообразия с `executeStep`).
 */
export async function executeMaracuyaChatStep(
  page: Page,
  step: MaracuyaChatStep,
  ctx: StepContext,
): Promise<void> {
  void ctx;
  switch (step.type) {
    case "chat_ask": {
      const chat = new ChatPage(page);
      await chat.composer.waitReady();
      // Ждём ответ chat-completion: подписываемся ДО отправки (иначе гонка).
      const askResponse = chat.composer.waitForAskResponse(timeouts.chatReply);
      await chat.composer.send(step.message);
      const response = await askResponse;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask → ${response.status()}`,
      ).toBeTruthy();
      return;
    }
    case "chat_expect_reply": {
      const chat = new ChatPage(page);
      // Композер возвращается в состояние send после окончания стриминга.
      await expect(page.locator('[data-state="send"]')).toBeVisible({
        timeout: step.timeoutMs ?? timeouts.chatReply,
      });
      const reply = (await chat.messages.last().innerText()).trim();
      expect(
        reply.length,
        "ответ ассистента не должен быть пустым",
      ).toBeGreaterThan(0);
      if (step.minLength !== undefined) {
        expect(
          reply.length,
          `ответ короче minLength=${step.minLength}`,
        ).toBeGreaterThanOrEqual(step.minLength);
      }
      if (step.containsAny && step.containsAny.length > 0) {
        const lower = reply.toLowerCase();
        const hit = step.containsAny.some((s) =>
          lower.includes(s.toLowerCase()),
        );
        expect(
          hit,
          `ответ не содержит ни одной из подстрок: ${step.containsAny.join(", ")}`,
        ).toBeTruthy();
      }
      return;
    }
    case "select_model": {
      const chat = new ChatPage(page);
      await chat.selectModel(step.model);
      return;
    }
    case "rename_chat": {
      const chat = new ChatPage(page);
      await chat.sidebar.renameActiveChat(step.title);
      await expect(
        page.getByText("Чат переименован", { exact: true }),
      ).toBeVisible({ timeout: timeouts.expect });
      await expect(chat.sidebar.chatRow(step.title)).toBeVisible({
        timeout: timeouts.expect,
      });
      return;
    }
    case "delete_chat": {
      const chat = new ChatPage(page);
      await chat.sidebar.deleteActiveChat();
      await expect(page.getByText("Удалено", { exact: true })).toBeVisible({
        timeout: timeouts.expect,
      });
      return;
    }
    case "regenerate": {
      const chat = new ChatPage(page);
      // Кнопка «Перегенерировать» рендерится только у СВОЕГО (user) сообщения
      // (MessageActions.isUser-ветка фронта) — берём последнюю такую кнопку
      // на всей странице (scope = body), а не последний контейнер ленты
      // (последний контейнер — обычно ответ ассистента, где этой кнопки нет).
      const regenerateButton = chat.messages.actionButton(
        "Перегенерировать",
        page.locator("body"),
      );
      await expect(regenerateButton).toBeVisible({ timeout: timeouts.element });
      const messageCountBefore = await chat.messages.containers().count();
      const regenerateAsk = chat.composer.waitForAskResponse(
        timeouts.chatReply,
      );
      await regenerateButton.click();
      const response = await regenerateAsk;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask (regenerate) → ${response.status()}`,
      ).toBeTruthy();
      // Композер возвращается в состояние send после окончания стриминга.
      await expect(page.locator('[data-state="send"]')).toBeVisible({
        timeout: timeouts.chatReply,
      });
      // Регенерация заменяет ответ на месте — число сообщений не растёт.
      await expect(chat.messages.containers()).toHaveCount(messageCountBefore);
      return;
    }
    case "reply_message": {
      const chat = new ChatPage(page);
      const assistantMessage = chat.messages.last();
      await chat.messages.actionButton("Ещё", assistantMessage).click();
      await chat.messages.moreMenuItem("Ответить").click();
      // Цитата подставляется в композер асинхронно — дожидаемся её появления
      // перед отправкой, иначе можно отправить сообщение без цитаты (гонка).
      await expect(chat.composer.shell()).toBeVisible({
        timeout: timeouts.expect,
      });
      const replyAsk = chat.composer.waitForAskResponse(timeouts.chatReply);
      await chat.composer.send(step.message);
      const response = await replyAsk;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask (reply) → ${response.status()}`,
      ).toBeTruthy();
      return;
    }
    case "delete_message": {
      const chat = new ChatPage(page);
      const messageCountBefore = await chat.messages.containers().count();
      const assistantMessage = chat.messages.last();
      await chat.messages.actionButton("Ещё", assistantMessage).click();
      await chat.messages.moreMenuItem("Удалить").click();
      // DeleteModal: подтверждение необратимого удаления.
      await chat.messages.deleteConfirmButton().click();
      await expect(chat.messages.containers()).toHaveCount(
        messageCountBefore - 1,
        { timeout: timeouts.element },
      );
      return;
    }
    case "create_agent": {
      const agents = new AgentsPanel(page);
      await agents.open();
      await agents.openCreateDialog();
      await agents.fillBasics(step.name, step.prompt);
      if (step.model !== undefined) {
        await agents.selectProviderAndModel(
          DEFAULT_AGENT_PROVIDER,
          new RegExp(escapeRegExp(step.model), "i"),
        );
      }
      await agents.save();
      await expect(
        agents.saveSuccessToast(),
        "после «Сохранить» должен появиться тост об успехе",
      ).toBeVisible({ timeout: timeouts.element });
      // «Сохранить» не закрывает диалог сам (см. докстринг AgentsPanel) —
      // закрываем явно.
      await agents.closeDialog();
      await expect(agents.dialog()).toBeHidden({ timeout: timeouts.expect });
      await expect(agents.row(step.name)).toBeVisible({
        timeout: timeouts.element,
      });
      return;
    }
    case "delete_agent": {
      const agents = new AgentsPanel(page);
      await agents.open();
      await agents.search(step.name);
      await agents.deleteAgent(step.name);
      await expect(agents.row(step.name)).toHaveCount(0, {
        timeout: timeouts.element,
      });
      return;
    }
  }
}

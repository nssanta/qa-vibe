import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { BasePage } from "./BasePage";
import { Composer } from "./components/Composer";
import { Sidebar } from "./components/Sidebar";
import { MessageList } from "./components/MessageList";
import { ModelSwitcher } from "./components/ModelSwitcher";
import { AttachmentPicker } from "./components/AttachmentPicker";

/**
 * Страница чата (/chat): агрегирует компоненты композера, сайдбара, ленты
 * сообщений и переключателя моделей.
 */
export class ChatPage extends BasePage {
  readonly composer: Composer;
  readonly sidebar: Sidebar;
  readonly messages: MessageList;
  readonly modelSwitcher: ModelSwitcher;
  readonly attachments: AttachmentPicker;

  constructor(page: Page) {
    super(page);
    this.composer = new Composer(page);
    this.sidebar = new Sidebar(page);
    this.messages = new MessageList(page);
    this.modelSwitcher = new ModelSwitcher(page);
    this.attachments = new AttachmentPicker(page);
  }

  async open(): Promise<void> {
    await this.goto("/chat");
  }

  /** Ждёт интерактивный композер (страница загружена, сессия поднята). */
  async waitReady(): Promise<void> {
    await this.composer.waitReady();
  }

  /** CTA «Войти» гостя (у залогиненного отсутствует). */
  loginCta(): Locator {
    return this.button("Войти", true).first();
  }

  /**
   * Выбирает модель/агента через переключатель (см. `ModelSwitcher`):
   * открывает диалог, кликает опцию по видимому названию и ждёт закрытия
   * диалога — признак успешного выбора (см. `tests/web/auth/chat-ops/
   * agent-switch.spec.ts`). Клик по УЖЕ выбранной модели — no-op на фронте
   * (`ChatAgentSwitcher.handleSelectBot`), поэтому диалог в этом случае не
   * закроется и шаг упадёт по таймауту — вызывающий (шаг `select_model`)
   * должен указывать модель, отличную от текущей.
   *
   * @param name Видимое название модели/агента (например «Pro» или «Air»).
   */
  async selectModel(name: string): Promise<void> {
    await this.modelSwitcher.open();
    await expect(this.modelSwitcher.dialog()).toBeVisible({ timeout: 10_000 });
    const option = this.modelSwitcher.option(name).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();
    await expect(this.modelSwitcher.dialog()).toBeHidden({ timeout: 10_000 });
  }

  /**
   * Кликает опцию переключателя по `data-bot-id`, НЕ дожидаясь закрытия
   * диалога — в отличие от `selectModel` (по имени), клик по боту с более
   * высоким классом модели, чем позволяет тариф, гейтится модалкой апгрейда
   * (`ChoosePlan`/`limitModalContent.ts`) вместо обычного выбора, и диалог
   * переключателя в этом случае может остаться открытым или закрыться без
   * смены модели — вызывающий сам решает, чего ждать дальше (см.
   * `tests/tiers/gating.spec.ts`).
   *
   * @param botId `data-bot-id` опции в открытом диалоге переключателя.
   */
  async openSwitcherAndClickBot(botId: string): Promise<void> {
    await this.modelSwitcher.open();
    await expect(this.modelSwitcher.dialog()).toBeVisible({ timeout: 10_000 });
    const option = this.modelSwitcher.optionById(botId);
    await option.scrollIntoViewIfNeeded();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();
  }

  /**
   * Модалка апгрейда тарифа (`ChoosePlan`) по точному заголовку. Компонент не
   * рендерит `role="dialog"` (см. maracuya_web/.../ChoosePlan.tsx) — заголовок
   * это обычный `<p>` внутри оверлея, поэтому ищем по тексту, как и в
   * остальных местах, где e2e ловит эту модалку (см. `demo.spec.ts`
   * `loginModal`).
   *
   * @param title Точный заголовок модалки (см. `tiers.ts` MODAL_TITLE).
   */
  upgradeModalByTitle(title: string): Locator {
    return this.page.getByText(title, { exact: true });
  }
}

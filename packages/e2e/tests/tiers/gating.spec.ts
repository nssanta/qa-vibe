import type { Page } from "@playwright/test";
import {
  test,
  expect,
  requireTier,
  requireSpendAllowed,
  projectTier,
} from "../../src/fixtures/web";
import { ChatPage } from "../../src/pages";
import { urls } from "../../src/config";
import {
  MODAL_TITLE,
  TIER_EXPECTATIONS,
  type BotTier,
} from "../../src/domains/maracuya/tiers";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./gating.meta";

annotateScenario(test, meta);

const PROMPT = "Привет! Ответь одним словом.";

interface CatalogBot {
  id: string;
  tier?: BotTier;
}

/** Достаёт из живого каталога первого бота нужного класса модели (или null). */
async function findBotByTier(
  page: Page,
  tier: BotTier,
): Promise<CatalogBot | null> {
  const res = await page.request.get(`${urls.api}/bots/list?page=1&limit=100`, {
    headers: { Origin: urls.web },
  });
  if (!res.ok()) throw new Error(`GET /bots/list → ${res.status()}`);
  const body = (await res.json()) as { bots?: CatalogBot[] };
  return (body.bots ?? []).find((b) => b.tier === tier) ?? null;
}

/**
 * Проверяет, что выбор `botId` и отправка сообщения приводят к модалке
 * апгрейда с заголовком `title` — независимо от того, срабатывает ли гейт
 * сразу при выборе в переключателе или только при отправке.
 */
async function expectGate(
  chat: ChatPage,
  botId: string,
  title: string,
): Promise<void> {
  await chat.open();
  await chat.waitReady();
  await chat.openSwitcherAndClickBot(botId);

  const modal = chat.upgradeModalByTitle(title);
  const dialogStillOpen = await chat.modelSwitcher
    .dialog()
    .isVisible()
    .catch(() => false);
  if (dialogStillOpen && (await modal.count()) === 0) {
    // Переключатель не закрылся и модалки ещё нет — гейт срабатывает при отправке.
    await chat.pw.keyboard.press("Escape").catch(() => {});
  }
  if ((await modal.count()) === 0) {
    await chat.composer.send(PROMPT);
  }
  await expect(modal).toBeVisible({ timeout: 15_000 });
}

/** Проверяет, что выбор `botId` и отправка проходят без какого-либо гейта. */
async function expectAllowed(chat: ChatPage, botId: string): Promise<void> {
  await chat.open();
  await chat.waitReady();
  await chat.openSwitcherAndClickBot(botId);
  await expect(chat.modelSwitcher.dialog()).toBeHidden({ timeout: 10_000 });

  const askResponse = chat.composer.waitForAskResponse();
  await chat.composer.send(PROMPT);
  await expect(chat.upgradeModalByTitle(MODAL_TITLE.featurePlus)).toHaveCount(
    0,
  );
  await expect(chat.upgradeModalByTitle(MODAL_TITLE.featurePro)).toHaveCount(0);
  const response = await askResponse;
  expect(
    response.ok(),
    `POST .../llm/user/chat/ask → ${response.status()}`,
  ).toBeTruthy();
}

test.describe("tiers · доступ к моделям (UI)", () => {
  test.beforeEach(() => requireTier());

  test("plus-класс модели: гейт ниже Plus, разрешено на Plus+", async ({
    page,
  }) => {
    const tier = projectTier();
    const bot = await findBotByTier(page, "plus");
    test.skip(!bot, "в живом каталоге нет бота класса plus для проверки");

    const chat = new ChatPage(page);
    const gateTitle = TIER_EXPECTATIONS[tier].plusModelGateTitle;
    if (gateTitle) {
      await expectGate(chat, bot!.id, gateTitle);
    } else {
      requireSpendAllowed();
      await expectAllowed(chat, bot!.id);
    }
  });

  test("pro-класс модели: гейт ниже Pro, разрешено на Pro", async ({
    page,
  }) => {
    const tier = projectTier();
    const bot = await findBotByTier(page, "pro");
    test.skip(!bot, "в живом каталоге нет бота класса pro для проверки");

    const chat = new ChatPage(page);
    const gateTitle = TIER_EXPECTATIONS[tier].proModelGateTitle;
    if (gateTitle) {
      await expectGate(chat, bot!.id, gateTitle);
    } else {
      requireSpendAllowed();
      await expectAllowed(chat, bot!.id);
    }
  });
});

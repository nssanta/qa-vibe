import type { Locator, Page, Request, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Model inheritance across chat boundaries, and the effect of switching the
 * active agent mid-chat on a subsequent regenerate.
 *
 * maracuya_web decides which agent gets pre-selected in a BRAND NEW chat via
 * `pickDefaultBot` (src/lib/virtualNewChat.ts:46-51):
 *
 *   const pickDefaultBot = (bots) =>
 *     bots.find((bot) => bot.is_last_used === true) ||
 *     bots.find((bot) => bot.is_default === true) ||
 *     bots[0];
 *
 * i.e. last used → account default → first in the catalog, in that priority
 * order. `is_last_used` is a server-owned flag; the client mirrors it
 * optimistically via `markBotLastUsed(id)` (store/bot/botStore.ts) the moment
 * a message is sent to that agent, and again when a virtual new chat
 * materializes. So the ONLY way to make a fresh chat prefer a non-default
 * agent is to have a real exchange with it first — Test 1 below does exactly
 * that: explicitly pick a non-default model, send a real message, wait for
 * the reply, then open ANOTHER new chat and confirm its header shows that
 * same model rather than falling back to the account default.
 *
 * Separately, regenerating a reply AFTER switching the chat's agent in the
 * header does not re-ask whoever originally answered: `handleRegenerate`
 * (components/ChatPage/new/MessagesArea.tsx:660-781) builds the request from
 * `selectedBotIds` — the agent selected RIGHT NOW — so the `ask` request's
 * `query_for_bots` array names the NEW agent. This was independently
 * confirmed by reading the current maracuya_web `dev` source (not just taken
 * on trust): `query_for_bots` is an array of `{id, image, name, message_id}`
 * built from the bots that are BOTH currently selected in the header AND
 * attached to the conversation (MessageStore.ts ~2367-2419); switching the
 * header agent PATCHes the conversation's bot list to just the new one
 * (ChatAgentSwitcher.handleSelectBot), so after a switch the prior agent's
 * answer becomes "stale" (queued for deletion via `stale_message_ids`) rather
 * than a live `regenerate_targets` entry. Test 2 below switches agents
 * mid-chat and asserts the regenerate request really queries the new agent
 * (by id, never by label) and not the old one.
 */

// Not in WebApp — needed only by this model-inheritance/regenerate flow, kept
// local per the port guide (mirrors agent-switch.spec.ts / regenerate.spec.ts).

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await
 * it AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

/**
 * Same endpoint as `waitForAskResponse`, but resolved from the REQUEST (not
 * the response) so the outgoing JSON body can be inspected via
 * `postDataJSON()` — needed by the regenerate test to see which agent was
 * actually queried. Call BEFORE the click, await it AFTER.
 */
function waitForAskRequest(page: Page): Promise<Request> {
  return page.waitForRequest(
    (req) => req.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(req.url()).pathname),
    { timeout: 60_000 },
  );
}

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

function lastMessage(page: Page): Locator {
  return messageContainers(page).last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

/** Message action button by its tooltip (`data-tooltip-content`), scoped to a message container. */
function messageAction(scope: Locator, tooltip: string): Locator {
  return scope.locator(`[data-tooltip-content="${tooltip}"]`).last();
}

/** All model/agent rows in the OPEN switcher dialog. */
function switcherOptions(app: WebApp): Locator {
  return app.switcherDialog().locator('button[data-bot-id]');
}

interface CatalogOption {
  botId: string;
  label: string;
}

/**
 * Open the switcher and select the first row this account can actually use,
 * skipping any row whose label equals `excludeLabel` (pass null to exclude
 * nothing). `trySelectModelOption` honestly reports a gated pick (upsell
 * modal) instead of a real switch, so a gated row is skipped rather than
 * mistaken for a successful one. Confirms the header shows the picked label
 * before returning. Returns null when nothing usable is left in the catalog.
 */
async function selectUsableModel(
  app: WebApp,
  page: Page,
  excludeLabel: string | null,
): Promise<CatalogOption | null> {
  await app.openAgentSwitcher();
  const options = switcherOptions(app);
  await expect(options.first(), 'список моделей в переключателе должен успеть отрисоваться').toBeVisible({
    timeout: 10_000,
  });
  const total = await options.count();
  const candidates: CatalogOption[] = [];
  for (let index = 0; index < total; index += 1) {
    const option = options.nth(index);
    const botId = await option.getAttribute('data-bot-id');
    const label = (await option.innerText()).trim();
    if (botId && label && label !== excludeLabel) candidates.push({ botId, label });
  }

  for (const candidate of candidates) {
    // A gated attempt on the PREVIOUS candidate closes the switcher itself
    // (trySelectModelOption's own Escape-Escape cleanup) — reopen before
    // trying the next row.
    if (!(await app.switcherDialog().isVisible().catch(() => false))) await app.openAgentSwitcher();
    const ok = await app.trySelectModelOption(app.botRow(candidate.botId));
    if (ok) {
      await expect(
        app.modelToggle(),
        `после выбора модели "${candidate.label}" переключатель в шапке должен показывать именно её`,
      ).toHaveText(candidate.label, { timeout: 10_000 });
      return candidate;
    }
  }
  if (await app.switcherDialog().isVisible().catch(() => false)) await page.keyboard.press('Escape');
  return null;
}

/** A bot entry inside the `ask` request's `query_for_bots` array. */
interface AskBotQuery {
  id?: string;
}

interface AskRegenerateBody {
  query_for_bots?: AskBotQuery[];
  regenerate_user_message_id?: string;
  // Referenced only for the diagnostic annotation below, never asserted on:
  // in THIS scenario (single prior answer from A, now switched to B)
  // `regenerate_targets` is legitimately empty (B never answered before), and
  // the retired A answer travels through `stale_message_ids` instead — see
  // the file docstring.
  regenerate_targets?: unknown;
  stale_message_ids?: unknown;
}

/**
 * Bot ids named in `query_for_bots`. Defensive about shape (tolerates a
 * missing/empty field, or entries without a usable `id`) so a real
 * structural mismatch surfaces as an informative assertion failure with the
 * full body attached, rather than a raw TypeError.
 */
function extractBotIds(entries: AskBotQuery[] | undefined): string[] {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) => entry?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
}

test.describe('web · действия в чате · наследование модели', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test('новый чат наследует модель, которой только что отвечали, а не дефолтную', async ({ page }) => {
    requireSpendAllowed(); // a real exchange is required — is_last_used never flips otherwise
    test.setTimeout(180_000);

    const app = new WebApp(page);
    await app.startNewChat();

    const modelBefore = (await app.modelToggle().innerText()).trim();
    expect(modelBefore.length, 'у переключателя модели в шапке должно быть непустое название').toBeGreaterThan(0);

    const pickedModel = await selectUsableModel(app, page, modelBefore);
    test.skip(
      pickedModel === null,
      '[ENV] на аккаунте нет доступной для выбора модели, отличной от текущей по умолчанию — ' +
        'проверять наследование между чатами не на чем',
    );

    const ask = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    const response = await ask;
    expect(
      response.ok(),
      `запрос отправки сообщения должен завершиться успешно, а сервер ответил ${response.status()}`,
    ).toBeTruthy();
    await expect(generatingState(page), 'генерация ответа должна завершиться').toHaveCount(0, { timeout: 90_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const replyText = (await lastMessage(page).innerText()).trim();
    expect(replyText.length, 'ответ агента не должен быть пустым').toBeGreaterThan(0);

    // The actual mechanic under test: a SECOND new chat, opened right after a
    // real exchange with the just-picked model, must default to THAT model
    // (is_last_used), not fall back to the account's normal default.
    await app.startNewChat();

    await expect(
      app.modelToggle(),
      `новый чат должен унаследовать модель "${pickedModel!.label}" (ей только что отвечали, ` +
        'is_last_used должен был проставиться), а не вернуться к модели по умолчанию',
    ).toHaveText(pickedModel!.label, { timeout: 15_000 });
  });

  test('перегенерация после смены агента в шапке отвечает новым агентом, а не старым', async ({ page }) => {
    requireSpendAllowed(); // two real completions: the initial send (agent A) + the regenerate (agent B)
    test.setTimeout(180_000);

    const app = new WebApp(page);
    await app.startNewChat();

    const modelA = await selectUsableModel(app, page, null);
    test.skip(
      modelA === null,
      '[ENV] на аккаунте не нашлось ни одной модели, доступной для выбора в переключателе — ' +
        'сравнивать агентов до/после регенерации не на чем',
    );

    const firstAsk = waitForAskResponse(page);
    await app.sendMessage('Ответь одним словом: тест');
    const firstResponse = await firstAsk;
    expect(
      firstResponse.ok(),
      `запрос отправки сообщения агенту A должен завершиться успешно, а сервер ответил ${firstResponse.status()}`,
    ).toBeTruthy();
    await expect(generatingState(page), 'генерация первого ответа должна завершиться').toHaveCount(0, {
      timeout: 90_000,
    });
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const userMessage = messageContainers(page).first();
    const userMessageId = await userMessage.getAttribute('data-chat-message-id');
    expect(userMessageId, 'у сообщения пользователя должен быть атрибут data-chat-message-id').toBeTruthy();

    const assistantMessageIdBefore = await lastMessage(page).getAttribute('data-chat-message-id');
    expect(assistantMessageIdBefore, 'у ответа агента A должен быть атрибут data-chat-message-id').toBeTruthy();

    const modelB = await selectUsableModel(app, page, modelA!.label);
    test.skip(
      modelB === null,
      '[ENV] на аккаунте нет второй модели, отличной от уже выбранной агентом A и доступной для выбора — ' +
        'регенерацию другим агентом проверить не на чем',
    );

    await userMessage.hover();
    const regenerateButton = messageAction(userMessage, 'Перегенерировать');
    await expect(
      regenerateButton,
      'у сообщения пользователя должна быть видна активная кнопка "Перегенерировать"',
    ).toBeVisible();
    await expect(regenerateButton, 'кнопка "Перегенерировать" должна быть доступна для клика').toBeEnabled();

    const regenerateRequestPromise = waitForAskRequest(page);
    await regenerateButton.click();
    const regenerateRequest = await regenerateRequestPromise;
    const regenerateResponse = await regenerateRequest.response();
    expect(
      regenerateResponse?.ok(),
      `запрос перегенерации должен завершиться успешно, а сервер ответил ${regenerateResponse?.status()}`,
    ).toBeTruthy();

    const body = regenerateRequest.postDataJSON() as AskRegenerateBody;
    const queriedBotIds = extractBotIds(body.query_for_bots);
    // Visibility net regardless of pass/fail (per the task's request to
    // surface the real body shape): attach the regenerate-specific fields to
    // the report so a human reviewing a real run sees them either way.
    test.info().annotations.push({
      type: 'note',
      description:
        `regenerate ask body — query_for_bots: ${JSON.stringify(body.query_for_bots)}; ` +
        `regenerate_targets: ${JSON.stringify(body.regenerate_targets)}; ` +
        `stale_message_ids: ${JSON.stringify(body.stale_message_ids)}; ` +
        `regenerate_user_message_id: ${JSON.stringify(body.regenerate_user_message_id)}`,
    });
    expect(
      queriedBotIds.length > 0,
      'тело запроса перегенерации должно называть выбранного агента через query_for_bots (или другое ' +
        `поле — сверьтесь с фактической структурой ниже) — фактическое тело: ${JSON.stringify(body)}`,
    ).toBeTruthy();
    expect(
      queriedBotIds.includes(modelB!.botId),
      `после смены агента на B ("${modelB!.label}", id=${modelB!.botId}) перегенерация должна запрашивать ` +
        `ответ именно у него — query_for_bots: ${JSON.stringify(body.query_for_bots)}`,
    ).toBeTruthy();
    expect(
      queriedBotIds.includes(modelA!.botId),
      `перегенерация не должна запрашивать старого агента A ("${modelA!.label}", id=${modelA!.botId}) — ` +
        `query_for_bots: ${JSON.stringify(body.query_for_bots)}`,
    ).toBeFalsy();
    expect(
      body.regenerate_user_message_id,
      'regenerate_user_message_id должен указывать на сообщение пользователя, у которого нажали ' +
        `"Перегенерировать" — фактическое тело: ${JSON.stringify(body)}`,
    ).toBe(userMessageId);

    await expect(generatingState(page), 'генерация нового ответа должна завершиться').toHaveCount(0, {
      timeout: 90_000,
    });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const assistantMessageIdAfter = await lastMessage(page).getAttribute('data-chat-message-id');
    expect(
      Boolean(assistantMessageIdAfter) && assistantMessageIdAfter !== assistantMessageIdBefore,
      'после перегенерации агентом B в ленте должен появиться новый ответ (другой data-chat-message-id), ' +
        'а не прежний ответ агента A',
    ).toBeTruthy();

    const replyTextAfter = (await lastMessage(page).innerText()).trim();
    expect(replyTextAfter.length, 'новый ответ агента B не должен быть пустым').toBeGreaterThan(0);
  });
});

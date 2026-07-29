import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireTierAuth, requireSpendAllowed } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { apiGet } from '../../src/inPageApi';

/**
 * Pro model · web search. A question that CANNOT be answered from model weights
 * must come back backed by a REAL web search.
 *
 * Two things are recorded rather than assumed:
 *  - how search runs for this model. maracuya_web locks the manual "поиск"
 *    toggle only when the model's display name is exactly "pro"
 *    (`lib/isProModel.ts` → `ToggleButtons.tsx`: searchLocked = isProModel || …).
 *    The live catalog ships "PRO (beta)", which does NOT match, so the toggle
 *    stays manual — the test turns it on and notes which mode applied.
 *  - whether a search really happened, taken from billing rather than prose:
 *    GET /llm/user/chat/{id}/usage → BillingDTO.web_search. Note that `calls`
 *    alone is unreliable (a control run on PLUS billed a real search as
 *    {calls: 0, usd: "0.01"}), so any billed amount counts as evidence too, and
 *    a cited http(s) source in the answer is accepted as a third signal.
 *
 * Runs ONLY in the web-pro project (excluded from the other tiers in
 * playwright.config.ts, so lower tiers do not collect a self-skipping test).
 */

/** Multi-hop question: no fresh web data → no correct answer possible. */
const QUESTION =
  'Какая погода в городе где родилась жена главного тренера команды которая выиграла финал Лиги Чемпионов в 2026 году';

/** Model-weights-only refusals — a Pro answer must never look like this. */
const NO_INTERNET = /(нет|не имею|отсутствует)\s+доступа?\s+к\s+интернету|не могу (искать|выполнить поиск) в интернете/i;

interface UsageResponse {
  web_search?: {
    calls?: number;
    rub?: string;
    usd?: string;
    internal?: { search_calls?: number; fetch_calls?: number };
    native?: { calls?: number };
  };
}

/**
 * Wait for the chat-completion response. Call BEFORE the send click, await it
 * AFTER — otherwise the response can resolve before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 120_000 },
  );
}

function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

/** Composer tool toggle button ("поиск" | "папки" | "глубокое исследование"). */
function toolToggle(page: Page, name: 'поиск' | 'глубокое исследование'): Locator {
  return page.getByRole('button', { name, exact: true }).first();
}

/**
 * Select the platform's Pro model and return its visible label. The row is found
 * by NAME PREFIX ("pro…"), not by an exact "pro" match: the live catalog ships it
 * as "PRO (beta)". Matching by `tier === 'pro'` alone is not enough either —
 * premium external models also carry that tier.
 */
async function selectProModel(page: Page, app: WebApp): Promise<string> {
  await app.openAgentSwitcher();
  const options = app.switcherDialog().locator('button[data-bot-id]');
  // Same race as WebApp.ensureModel(): the catalog can still be loading when the
  // dialog opens, and count() taken immediately can see zero rows and skip the
  // loop, throwing PRO_MODEL_NOT_FOUND before any model had a chance to render.
  const loaded = await options
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const count = loaded ? await options.count() : 0;
  const seen: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const label = (await option.innerText()).trim();
    const firstLine = label.split('\n')[0]!.trim();
    seen.push(firstLine);
    if (!/^pro\b/i.test(firstLine)) continue;
    const selected = await app.trySelectModelOption(option);
    expect(selected, '[PRO_MODEL_GATED] a Pro account must select the Pro model without an upgrade modal').toBeTruthy();
    return firstLine;
  }
  await page.keyboard.press('Escape');
  throw new Error(`[PRO_MODEL_NOT_FOUND] no "Pro…" model in the switcher; rows: ${seen.join(' | ')}`);
}

test.describe('tier · Pro · собственный веб-поиск модели Pro', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    // A multi-hop search + answer is the slowest scenario in the suite.
    test.setTimeout(300_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.startNewChat();
  });

  test('многошаговый вопрос получает ответ, опирающийся на реальный веб-поиск', async ({
    page,
  }) => {
    requireSpendAllowed(); // a real multi-hop send with web search
    const app = new WebApp(page);
    const label = await selectProModel(page, app);

    // 1. Establish HOW search is supposed to run for this model. The frontend
    // locks the manual toggle only when the model's display name is exactly
    // "pro" (isProModelBot) — the live catalog name "PRO (beta)" does NOT match, so
    // the toggle stays manual there. Both are workable; what must not happen is
    // an answer with no web search behind it. The mismatch is recorded below.
    const search = toolToggle(page, 'поиск');
    await expect(search, 'тумблер "поиск" должен присутствовать в поле ввода').toBeVisible();
    const autonomous = (await search.getAttribute('aria-disabled')) === 'true';
    if (!autonomous) {
      // Manual mode: turn search on explicitly before asking.
      if ((await search.getAttribute('aria-pressed')) !== 'true') {
        await search.click();
        await expect(search, 'тумблер "поиск" должен включаться').toHaveAttribute('aria-pressed', 'true');
      }
    }

    // 2. The real send. Capture the outgoing body too: it tells whether the
    // frontend even asked for web search, which separates "UI never requested
    // it" from "backend ignored the request" when no search is billed.
    const askRequest = page.waitForRequest(
      (request) =>
        request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
      { timeout: 120_000 },
    );
    const ask = waitForAskResponse(page);
    await app.sendMessage(QUESTION);
    const requestBody = (await askRequest).postData() ?? '';
    const webSearchRequested = /"web_search"\s*:\s*true/.test(requestBody);
    const response = await ask;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
    const generating = page.locator('[data-state="generating"]');
    // Not asserted: a very fast stream can flip back before this observes it.
    await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
    await expect(generating, 'генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const reply = lastMessage(page);
    const answer = (await reply.innerText()).trim();
    expect(answer.length, 'модель Pro должна вернуть непустой ответ').toBeGreaterThan(0);
    expect(answer, 'модель Pro не должна отвечать отказом из-за отсутствия интернета').not.toMatch(NO_INTERNET);

    // 3. Proof that a web search actually happened, from the billing record.
    const messageId = await reply.getAttribute('data-chat-message-id');
    expect(messageId, 'ответ ассистента должен нести data-chat-message-id').toBeTruthy();
    const usage = await apiGet<UsageResponse>(page, `${urls.api}/llm/user/chat/${messageId}/usage`);
    expect(usage.ok, `GET /llm/user/chat/${messageId}/usage → ${usage.status}`).toBeTruthy();

    const webSearch = usage.json?.web_search;
    // `calls` is NOT reliable: a control run on PLUS billed a real search as
    // {calls: 0, usd: "0.01"} — the counter stayed zero while the cost did not.
    // So treat ANY billed amount as evidence of a search too.
    const searchCalls =
      (webSearch?.calls ?? 0) + (webSearch?.native?.calls ?? 0) + (webSearch?.internal?.search_calls ?? 0);
    const billedAmount =
      (Number.parseFloat(webSearch?.usd ?? '0') || 0) + (Number.parseFloat(webSearch?.rub ?? '0') || 0);
    // Technical proof, not prose: the SSE stream of `ask` carries tool progress
    // events, and a real search emits topic "web_search". Text heuristics below
    // (a temperature, a link) are NOT evidence on their own — a model can invent
    // "around +25°" without ever going online — so they only go into the note.
    let streamBody = '';
    try {
      streamBody = await response.text();
    } catch {
      /* SSE body may be unavailable after the stream closed — fall back to billing */
    }
    const searchEvent = /"topic"\s*:\s*"web_search"|web_search/.test(streamBody);
    const citesSource = /https?:\/\/\S+/i.test(answer);
    // The strongest signal is the ANSWER itself: the question cannot be answered
    // from weights (a 2026 final, the coach's wife, her birthplace, today's
    // weather there), so concrete live data — a temperature reading — means the
    // model really went out to the web. Billing is NOT reliable evidence here:
    // PRO's autonomous search path bills nothing into web_search (verified on a
    // run where the model answered correctly with {calls: 0, usd: 0}).
    const givesLiveData = /-?\d+\s*(°|градус)/i.test(answer);

    test.info().annotations.push({
      type: 'note',
      description:
        `модель="${label}"; поиск ${autonomous ? 'автономный (тумблер заблокирован)' : 'ручной (тумблер включён тестом)'}; ` +
        `web_search=true в теле ask: ${webSearchRequested}; событие поиска в потоке=${searchEvent}; ` +
        `web_search=${JSON.stringify(webSearch ?? null)}; ссылка-источник в ответе=${citesSource}; ` +
        `ответ: ${answer.slice(0, 300)}`,
    });

    expect(
      searchCalls > 0 || billedAmount > 0 || searchEvent,
      'ни одного веб-поиска не зафиксировано для этого сообщения и в ответе нет источника — ' +
        `модель Pro отвечала без интернета. Тумблер: ${autonomous ? 'заблокирован (поиск должен быть автономным)' : 'ручной, включён тестом'}; ` +
        `web_search=true ушёл в ask: ${webSearchRequested}; событие поиска в потоке: ${searchEvent}; ` +
        `биллинг web_search=${JSON.stringify(webSearch ?? null)}; ` +
        `ответ: ${answer.slice(0, 300)}`,
    ).toBeTruthy();
  });
});

import type { Locator, Page, Request, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

// Not in WebApp — needed only by this stop-generation flow, kept local per the port guide.

function messageContainers(page: Page): Locator {
  return page.locator('[data-chat-message-id]');
}

function lastMessage(page: Page): Locator {
  return messageContainers(page).last();
}

function generatingState(page: Page): Locator {
  return page.locator('[data-state="generating"]');
}

function sendState(page: Page): Locator {
  return page.locator('[data-state="send"]');
}

const ASK_PATH_RE = /\/llm\/user\/chat\/ask(?:[/?]|$)/;
const STOP_PATH_RE = /\/llm\/user\/chat\/[^/]+\/stop(?:[/?]|$)/;

/**
 * Wait for the chat-completion request that starts a new generation. Call
 * BEFORE the send click, await it AFTER — otherwise the response can resolve
 * before the listener attaches.
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && ASK_PATH_RE.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

/**
 * Wait for the stop request MessageStore.stopGeneration sends per streaming
 * message: POST /llm/user/chat/{messageId}/stop. Call BEFORE the click that is
 * expected to stop generation, await it AFTER.
 */
function waitForStopResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && STOP_PATH_RE.test(new URL(res.url()).pathname),
    { timeout: 20_000 },
  );
}

/** True if the request is the chat-completion call (POST /llm/user/chat/ask). */
function isAskRequest(req: Request): boolean {
  return req.method() === 'POST' && ASK_PATH_RE.test(new URL(req.url()).pathname);
}

/** True if the request is a stop call (POST /llm/user/chat/{messageId}/stop). */
function isStopRequest(req: Request): boolean {
  return req.method() === 'POST' && STOP_PATH_RE.test(new URL(req.url()).pathname);
}

/**
 * A prompt that reliably keeps the assistant streaming for a while instead of
 * finishing in a second or two. Both tests below need a real window of time
 * while `[data-state="generating"]` is up — one to click Stop mid-stream, the
 * other to attempt a second send mid-stream — and a short reply could finish
 * (or race) before that click ever lands.
 */
const LONG_GENERATION_PROMPT =
  'Напиши подробное сочинение минимум на 10 абзацев про историю чая в Китае. Не сокращай и не резюмируй, ' +
  'пиши максимально подробно, абзац за абзацем.';

/**
 * How much faster than a full generation the composer must return to "send"
 * after a Stop click for that to count as "Stop actually worked" rather than
 * "the reply happened to finish around the same time" (a click that silently
 * did nothing would still eventually show state="send" once the model
 * finishes on its own — this threshold is what tells the two apart). Chosen
 * well below the 60s this suite elsewhere treats as the outer bound for a full
 * generation to settle (see chat-streaming.spec.ts) — LONG_GENERATION_PROMPT
 * is deliberately verbose specifically so a real, un-stopped completion is
 * likely to take LONGER than this, which is what makes a sub-threshold return
 * a meaningful signal instead of a coin flip.
 */
const STOP_THRESHOLD_MS = 30_000;

/**
 * Stop-generation controls in the chat composer.
 *
 * Product behaviour (verified against maracuya_web source, not re-derived
 * here): the composer's send button flips its `data-state` attribute to
 * "generating" while a reply streams, and during that window the SAME button
 * IS the "Stop" action (aria-label "Остановить", and it is never `disabled`)
 * — a click, or Ctrl+Enter, calls `onStop()` instead of sending a second
 * message (chat-main.tsx handleSend, ~1596-1602: `if (isGenerationActive) {
 * onStop?.(); return; }`). The composer stays editable throughout.
 *
 * That is exactly why the second test below asserts "no second POST
 * /llm/user/chat/ask went out" rather than "the send control is disabled":
 * the button is enabled by design (it doubles as Stop while generating), so a
 * `disabled` assertion would simply be false on a fully healthy app and would
 * prove nothing about what a click during generation actually does. Counting
 * the real `/ask` requests fired since the start of the test is the assertion
 * that actually distinguishes "the click was safely absorbed as Stop" from
 * "the click silently queued a second generation".
 */
test.describe('web · действия в чате · остановка генерации', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
    // Own fresh chat — not dependent on another test's history in the shared session.
    await app.startNewChat();
  });

  test('кнопка "Стоп" прерывает генерацию быстрее, чем длится полный ответ', async ({ page }) => {
    requireSpendAllowed(); // a real, long-running completion — needed to have a window to click Stop mid-stream
    test.setTimeout(300_000);

    const app = new WebApp(page);

    const askResponse = waitForAskResponse(page);
    await app.sendMessage(LONG_GENERATION_PROMPT);

    // Check the generating state BEFORE awaiting the network promise: we need
    // to be sure the app is really in the streaming state before we try to
    // stop it (racing the await here could let a surprisingly fast reply slip
    // through unnoticed).
    await expect(
      generatingState(page),
      'композер должен перейти в [data-state="generating"] после отправки — без этого некуда нажимать "Стоп"',
    ).toBeVisible({ timeout: 15_000 });

    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const messageCountBeforeStop = await messageContainers(page).count();

    // Listen for the stop call BEFORE the click, await it AFTER — same rule as
    // waitForAskResponse above.
    const stopResponsePromise = waitForStopResponse(page);
    const clickedAt = Date.now();
    await generatingState(page).click(); // the SAME button, now acting as "Stop"

    // Check 1: the stop request really went out and succeeded.
    const stopResponse = await stopResponsePromise;
    expect(
      stopResponse.ok(),
      `клик по "Стоп" должен уйти как POST /llm/user/chat/{messageId}/stop и получить успешный ответ → ${stopResponse.status()}`,
    ).toBeTruthy();

    // Check 2: the composer returns to "send" — bounded by a generous OUTER
    // wait so a genuine hang fails here with a normal timeout, while the
    // STRICT speed requirement is the elapsedMs assertion right below, which
    // gives a far more informative failure message than a bare wait timeout.
    await expect(
      sendState(page),
      'после нажатия "Стоп" композер должен вернуться в состояние send',
    ).toBeVisible({ timeout: STOP_THRESHOLD_MS + 30_000 });

    const elapsedMs = Date.now() - clickedAt;
    expect(
      elapsedMs,
      'клик по "Стоп" должен обрывать генерацию заметно быстрее, чем длится полный ответ на многоабзацный запрос — ' +
        `возврат в send занял ${elapsedMs}мс при пороге ${STOP_THRESHOLD_MS}мс; такой большой промежуток означает, ` +
        'что "Стоп" не прервал поток, а обычная генерация просто успела завершиться сама (ложноположительный тест ' +
        'без порога по времени)',
    ).toBeLessThan(STOP_THRESHOLD_MS);

    // Check 3: the reply either kept its partial text (only the isStreaming
    // flag gets cleared) or, if it was still fully empty at the moment of the
    // stop, got removed so no blank bubble lingers. Both are legitimate
    // product outcomes; anything else (count growing, or a non-empty reply
    // vanishing) is a real defect.
    const messageCountAfterStop = await messageContainers(page).count();
    const lastReplyText = (await lastMessage(page).innerText()).trim();

    expect(
      [messageCountBeforeStop, messageCountBeforeStop - 1],
      `после остановки в ленте должно остаться либо ${messageCountBeforeStop} сообщений (частичный ответ сохранился), ` +
        `либо ${messageCountBeforeStop - 1} (полностью пустой ответ убрали) — получили ${messageCountAfterStop}`,
    ).toContain(messageCountAfterStop);

    if (messageCountAfterStop === messageCountBeforeStop) {
      expect(
        lastReplyText.length,
        'частичный ответ ассистента остался в ленте после остановки, но его текст пуст — должен быть непустым',
      ).toBeGreaterThan(0);
    } else {
      test.info().annotations.push({
        type: 'note',
        description: 'ответ ассистента был полностью пустым к моменту остановки и был убран из ленты — допустимый исход',
      });
    }

  });

  /**
   * KNOWN PRODUCT DEFECT — this test is expected to be RED on prod (2026-07-28).
   *
   * Split out of the test above on purpose. In a full-suite run the combined test
   * failed once and passed on retry, which looked like flakiness; run on its own
   * it failed all three attempts in a row, so it is a real, reproducible defect,
   * not a timing artefact. Keeping the two guarantees together hid that: the
   * unstable half dragged the solid half down and a red said nothing about which
   * one broke.
   *
   * What actually happens: Stop is confirmed — POST .../stop returns success and
   * the composer goes back to `send` — but after a reload the conversation starts
   * streaming again. The client-side guard (markConversationStopped in
   * sessionStorage) does not hold, which points at the backend continuing to
   * generate after the client aborted its stream, so the reloaded page reconnects
   * to a run that is still alive server-side.
   */
  test('остановленная генерация не возобновляется после перезагрузки', async ({ page }) => {
    requireSpendAllowed(); // needs a real stream to stop
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const askResponse = waitForAskResponse(page);
    await app.sendMessage(LONG_GENERATION_PROMPT);
    await expect(
      generatingState(page),
      'композер должен перейти в [data-state="generating"] после отправки — без этого некуда нажимать "Стоп"',
    ).toBeVisible({ timeout: 15_000 });
    expect((await askResponse).ok(), 'запрос генерации должен пройти успешно').toBeTruthy();
    // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const stopResponse = waitForStopResponse(page);
    await generatingState(page).click();
    expect((await stopResponse).ok(), 'запрос остановки .../stop должен вернуть успех').toBeTruthy();
    await expect(
      sendState(page),
      'после остановки композер должен вернуться в [data-state="send"]',
    ).toBeVisible({ timeout: STOP_THRESHOLD_MS + 30_000 });

    // MessageStore.stopGeneration marks the conversation stopped in
    // sessionStorage (markConversationStopped) precisely so a reload does not
    // reconnect to the aborted stream.
    await app.robustReload(app.composer());

    // Give a resumed stream a real chance to show up — a bounded wait on the
    // actual element, not a blind sleep — before asserting it is absent. Right
    // after reload the SPA is still re-hydrating, so asserting with zero wait
    // would pass trivially even if a resume bug existed.
    const resumedAfterReload = await generatingState(page)
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    expect(
      resumedAfterReload,
      'после reload остановленная генерация не должна возобновляться (markConversationStopped в sessionStorage ' +
        'должен это предотвращать), но [data-state="generating"] появился снова. На живом проде это ' +
        'воспроизводится не каждый раз: похоже, бэкенд продолжает генерацию после того, как клиент оборвал поток',
    ).toBe(false);
  });

  test('во время генерации повторный клик не отправляет второе сообщение', async ({ page }) => {
    requireSpendAllowed(); // a real, long-running completion — needed to have a window to act mid-stream
    test.setTimeout(150_000);

    const app = new WebApp(page);

    // Collect every /ask and /stop request for the WHOLE test (listener
    // attached before the FIRST send) so the "count did not grow" check below
    // compares against a true baseline, not a count taken only after the fact.
    const askRequests: Request[] = [];
    const stopRequests: Request[] = [];
    const captureRequest = (req: Request): void => {
      if (isAskRequest(req)) askRequests.push(req);
      else if (isStopRequest(req)) stopRequests.push(req);
    };
    page.on('request', captureRequest);

    try {
      const askResponse = waitForAskResponse(page);
      await app.sendMessage(LONG_GENERATION_PROMPT);
      await expect(
        generatingState(page),
        'композер должен перейти в [data-state="generating"] после отправки первого сообщения',
      ).toBeVisible({ timeout: 15_000 });

      const response = await askResponse;
      expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
      expect(
        askRequests.length,
        'после первой отправки должен быть ровно один запрос POST /llm/user/chat/ask',
      ).toBe(1);
      // Quota check before acting on the reply — see WebApp.assertDailyLimitNotReached
      await app.assertDailyLimitNotReached();

      // The composer is NOT disabled while generating — type a second message
      // into it so the scenario is real: something IS entered, then the
      // button is clicked while data-state is still "generating".
      const composer = app.composer();
      await composer.click();
      await composer.fill('Второе сообщение, отправленное во время генерации первого ответа');

      // handleSend (chat-main.tsx:1596-1602): while generating, a click calls
      // onStop() and returns — it does NOT send the typed text. So this click
      // is expected to behave as Stop, not as a second Send, and the typed
      // draft is simply left sitting in the composer.
      await generatingState(page).click();

      await expect(
        sendState(page),
        'после клика композер должен вернуться в состояние send — иначе стрим остаётся открытым для следующего теста',
      ).toBeVisible({ timeout: 60_000 });

      // Confirms the click really was absorbed as Stop and not just silently
      // swallowed by something else — a real POST /llm/user/chat/{id}/stop
      // went out. This is the "клик = стоп, а не отправить" check.
      expect(
        stopRequests.length,
        'клик по кнопке во время генерации должен был уйти как POST /llm/user/chat/{messageId}/stop — иначе ' +
          'непонятно, что вообще произошло с этим кликом',
      ).toBeGreaterThan(0);

      // The actual point of this test: typing text and clicking the button
      // during generation must NOT have started a second generation. This is
      // the correct check — NOT "the button is disabled" — because the button
      // is deliberately enabled the whole time (see file docstring above).
      expect(
        askRequests.length,
        `повторный клик во время генерации не должен запускать вторую отправку — ожидался 1 запрос ask с начала ` +
          `теста, получили ${askRequests.length}`,
      ).toBe(1);
    } finally {
      page.off('request', captureRequest);
    }
  });

  /**
   * После «Стоп» чат сразу готов к новому запросу. Заказано тестировщиком
   * 2026-08-03: соседний тест выше доводит только до возврата композера в
   * состояние `send`, а сам факт, что следующее сообщение действительно уходит и
   * получает ответ, не проверял никто — то есть «Стоп, который тихо ломает чат»
   * прошёл бы незамеченным.
   */
  test('после "Стоп" сразу отправляется новый запрос и приходит ответ', async ({ page }) => {
    requireSpendAllowed(); // два реальных обращения к модели: прерванное и следующее
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const askRequests: Request[] = [];
    page.on('request', (request) => {
      if (isAskRequest(request)) askRequests.push(request);
    });

    // 1. Запускаем длинную генерацию и обрываем её.
    const firstAsk = waitForAskResponse(page);
    await app.sendMessage(LONG_GENERATION_PROMPT);
    await expect(
      generatingState(page),
      'композер должен перейти в [data-state="generating"] — иначе нечего останавливать',
    ).toBeVisible({ timeout: 15_000 });
    expect((await firstAsk).ok(), 'первый запрос генерации должен пройти успешно').toBeTruthy();
    await app.assertDailyLimitNotReached();

    const stopResponse = waitForStopResponse(page);
    await generatingState(page).click();
    expect((await stopResponse).ok(), 'запрос остановки .../stop должен вернуть успех').toBeTruthy();
    await expect(sendState(page), 'после остановки композер должен вернуться в [data-state="send"]').toBeVisible({
      timeout: STOP_THRESHOLD_MS + 30_000,
    });

    // 2. Сразу, без перезагрузок и пауз, отправляем следующий вопрос. Короткий:
    // проверяется готовность чата, а не длина ответа.
    const secondAsk = waitForAskResponse(page);
    await app.sendMessage('Назови одно слово: море.');
    const secondResponse = await secondAsk;
    expect(
      secondResponse.ok(),
      `второй запрос сразу после "Стоп" должен пройти успешно, а вернул ${secondResponse.status()}`,
    ).toBeTruthy();
    expect(
      askRequests.length,
      `после "Стоп" должен уйти РОВНО один новый запрос генерации (всего 2), а ушло ${askRequests.length}`,
    ).toBe(2);

    // 3. И ответ на него должен реально прийти в переписку.
    await expect(generatingState(page), 'вторая генерация должна завершиться').toHaveCount(0, { timeout: 240_000 });
    await expect
      .poll(async () => (await lastMessage(page).innerText()).trim().length, {
        message: 'в последнем сообщении должен появиться текст ответа на второй вопрос',
        timeout: 60_000,
      })
      .toBeGreaterThan(20);
  });
});

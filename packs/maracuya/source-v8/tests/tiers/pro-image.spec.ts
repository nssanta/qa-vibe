import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireTierAuth, requireSpendAllowed } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { solidPng } from '../../src/visionCheck';
import { bodyCarriesFile, uploadedFile } from '../../src/uploads';

/**
 * Pro model · image generation & image editing through its OWN built-in tool.
 *
 * Deliberately does NOT call `enableImageMode()`: that flips the composer into
 * the platform's dedicated image-generation UI mode, which would test that mode
 * switch rather than the model. PRO is expected to recognise a drawing/editing
 * request from plain text on its own and reach for its internal generation
 * tool — so both tests just ASK in natural language and check a real image
 * comes back in the transcript.
 *
 * Runs ONLY in the web-pro project (excluded elsewhere in playwright.config.ts,
 * mirroring pro-doc-read.spec.ts / pro-search.spec.ts).
 */

/**
 * Select the platform's Pro model and return its visible label. Matched by NAME
 * PREFIX ("pro…"), not exact "pro": the live catalog ships it as "PRO (beta)".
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
    const firstLine = (await option.innerText()).trim().split('\n')[0]!.trim();
    seen.push(firstLine);
    if (!/^pro\b/i.test(firstLine)) continue;
    const selected = await app.trySelectModelOption(option);
    expect(selected, '[PRO_MODEL_GATED] аккаунт Pro должен выбирать модель Pro без апселла').toBeTruthy();
    return firstLine;
  }
  await page.keyboard.press('Escape');
  throw new Error(`[PRO_MODEL_NOT_FOUND] нет модели "Pro…" в переключателе; строки: ${seen.join(' | ')}`);
}

/** Last chat bubble in the transcript. */
function lastMessage(page: Page): Locator {
  return page.locator('[data-chat-message-id]').last();
}

/**
 * Wait for streaming to finish by polling the `[data-state="generating"]` flag
 * instead of a fixed sleep — a fixed pause is either wastefully long or races a
 * slow image render, and either produced flaky reds in the other tier specs.
 */
async function waitForGenerationDone(page: Page): Promise<void> {
  const generating = page.locator('[data-state="generating"]');
  // Not asserted: a very fast stream can flip back before this observes it.
  await generating.waitFor({ state: 'visible', timeout: 60_000 }).catch(() => {});
  await expect(generating, 'генерация должна завершиться').toHaveCount(0, { timeout: 300_000 });
  // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
  await new WebApp(page).assertDailyLimitNotReached();
}

/**
 * A real image in the reply: either an <img> inside the last message bubble, or
 * the platform's "available for 7 days" caption next to it. `.or()` lets a
 * single `expect(...).toBeVisible()` cover both without racing two locators by
 * hand.
 */
function generatedImage(page: Page, app: WebApp): Locator {
  // .first() AFTER .or(): when the reply has both the picture and the caption,
  // the union resolves to two elements and strict mode throws instead of passing.
  return lastMessage(page).locator('img').first().or(app.imageReadyCaption()).first();
}

/**
 * Wait for the chat-completion response. Arm it BEFORE the send action, await
 * it AFTER — otherwise the response can resolve before the listener attaches
 * (same helper/race as tests/tiers/pro-search.spec.ts).
 */
function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 120_000 },
  );
}

/**
 * A raw, unexecuted tool call leaking into the visible answer, e.g.
 * `<|tool_call>call:generate_image{prompt: "..."}<tool_call|>`. Seen on live prod
 * 2026-07-27: the model asks for the tool, nothing runs it, and the user is shown
 * the internal call as plain text. Worth its own message — it is a different
 * failure from "the image came back without a preview".
 */
const RAW_TOOL_CALL = /tool_call|call:\s*generate_image/i;

/**
 * The model says it produced a picture (often naming a file like
 * raccoon_rocket.svg) but the chat renders no preview. Distinguishing this from
 * "nothing was generated at all" matters for the bug report: one is a broken
 * tool call, the other a rendering gap. Reproduced by hand on 2026-07-27.
 */
const CLAIMS_IMAGE = /(вот ваш[еа]|готово|изображение|картинк)/i;
const NAMES_FILE = /\.(svg|png|jpe?g|webp)\b/i;

/**
 * A `render_artifact` event in the ask SSE body: the orchestrator shipped the
 * generated file to the artifact panel instead of inlining it, and the frontend
 * has NO renderer for that panel at all — confirmed on live prod 2026-07-27 for
 * an SVG produced by image_create. The picture silently disappears; only "Вот
 * ваше изображение: …" survives. This is technical proof from the response BODY,
 * unlike CLAIMS_IMAGE/NAMES_FILE above, which only guess from visible prose.
 *
 * Matches the payload shape actually captured on prod, not just the status
 * message — the block arrives as
 *   "artifacts":[{"type":"artifact","artifact":{"kind":"html",
 *                 "title":"blue_square.svg","code":"<svg …/>"}}]
 * with `images: null`, i.e. the image really is delivered, just into a panel
 * nothing renders.
 */
const RENDER_ARTIFACT = /render_artifact|"artifacts"\s*:\s*\[|"kind"\s*:\s*"html"/i;

/**
 * Best-effort check of the ask response's SSE body for a RENDER_ARTIFACT event.
 * Wrapped in try/catch like pro-search.spec.ts: the stream can be unreadable
 * once closed, and that must degrade to "no evidence found", never break the
 * test — the DOM assertion right after this call already carries the verdict.
 */
async function wentToArtifactPanel(response: Response): Promise<boolean> {
  try {
    return RENDER_ARTIFACT.test(await response.text());
  } catch {
    return false;
  }
}

/** Extra hint appended to a failure so the report says WHICH symptom occurred. */
function symptomHint(answer: string, artifactPanel = false): string {
  // Checked first: unlike the three text heuristics below, this one is read
  // straight from the response body, not guessed from the visible reply.
  if (artifactPanel) return ' [симптом: файл ушёл в артефакт-панель, которой на фронте нет]';
  if (RAW_TOOL_CALL.test(answer)) return ' [симптом: невыполненный вызов инструмента попал в текст]';
  if (NAMES_FILE.test(answer)) return ' [симптом: изображение отдано файлом, но превью в чате не отрисовано]';
  if (CLAIMS_IMAGE.test(answer)) return ' [симптом: модель утверждает, что изображение готово, но в чате его нет]';
  return '';
}

test.describe('tier · Pro · генерация и изменение изображений', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    // Slow tester connection + a real image generation call: give it plenty of room.
    test.setTimeout(600_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.startNewChat();
  });

  test('модель Pro генерирует изображение по запросу', async ({ page }) => {
    requireSpendAllowed(); // real generation call, costs money
    const app = new WebApp(page);
    const label = await selectProModel(page, app);

    // No enableImageMode(): PRO must recognise the drawing request from plain
    // text itself and call its own generation tool.
    const ask = waitForAskResponse(page);
    await app.sendMessage('Нарисуй изображение: красный круг на белом фоне');
    const response = await ask;
    await waitForGenerationDone(page);

    const reply = lastMessage(page);
    const answer = (await reply.innerText()).trim();
    expect(
      answer,
      `вызов инструмента генерации не исполнился и попал в ответ пользователю как текст; ответ: ${answer.slice(0, 300)}`,
    ).not.toMatch(RAW_TOOL_CALL);
    const artifactPanel = await wentToArtifactPanel(response);
    await expect(
      generatedImage(page, app),
      `модель "${label}" должна вернуть реальное изображение (img в сообщении или подпись ` +
        `"доступно 7 дней"), а его нет${symptomHint(answer, artifactPanel)}; ответ модели: ${answer.slice(0, 300)}`,
    ).toBeVisible({ timeout: 60_000 });
  });

  test('модель Pro изменяет приложенное изображение (ч/б)', async ({ page }) => {
    requireSpendAllowed(); // real upload + real edit generation, costs money
    const app = new WebApp(page);
    const label = await selectProModel(page, app);

    // 1. Attach a solid-blue square: a synthetic, unambiguous source image, so a
    // green run can only mean the model actually received and edited THIS file.
    const upload = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
      { timeout: 120_000 },
    );
    await app.chatFileInput().setInputFiles({
      name: 'e2e-pro-edit-src.png',
      mimeType: 'image/png',
      buffer: solidPng(96, [30, 90, 220]),
    });
    const uploadResponse = await upload;
    expect(uploadResponse.ok(), `upload → ${uploadResponse.status()}`).toBeTruthy();
    const attached = await uploadedFile(uploadResponse, 'e2e-pro-edit-src.png');

    // 2. The upload response alone is NOT the readiness signal: the app commits
    // the file a moment later and keeps [data-state="send"] disabled until then.
    // Sending too early posts a bare text prompt with no file attached (the same
    // race src/visionCheck.ts works around). Type the prompt, then wait for the
    // send button itself to report ready — the product's own readiness signal,
    // not a guessed attachment-preview selector (there isn't a stable one).
    const sendButton = page.locator('[data-state="send"]');
    await app.composer().click();
    // Ask for an operation PRO actually has. Its own words on live prod: "у меня
    // нет инструментов для изменения цветов или редактирования фона... я могу
    // изменять размер, обрезать, поворачивать или менять цветовой режим (ч/б)".
    // Asking to recolour the background tested a capability that does not exist.
    await app.composer().fill('Сделай это изображение чёрно-белым и верни изменённое изображение.');
    await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
      timeout: 120_000,
    });

    // 3. Arm the request listener BEFORE the click (a response can otherwise
    // resolve before it attaches), then prove the file really rode along in the
    // ask body. If it didn't, a missing edit means "upload wiring broke", not
    // "the model ignored the image" — the assert below must say which.
    const askRequest = page.waitForRequest(
      (request) => request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
      { timeout: 120_000 },
    );
    const ask = waitForAskResponse(page);
    await sendButton.click();
    const requestBody = (await askRequest).postData() ?? '';
    // Match the concrete uploaded file, not the JSON shape: the composer may send
    // ids as plain strings, and a shape check then claims "the file never left the
    // browser" while the screenshot plainly shows it attached.
    expect(
      bodyCarriesFile(requestBody, attached),
      `файл (${attached.id || attached.name}) не ушёл в запрос ask — ` +
        'модель физически не могла получить изображение для правки',
    ).toBeTruthy();

    await waitForGenerationDone(page);

    const reply = lastMessage(page);
    const answer = (await reply.innerText()).trim();
    const artifactPanel = await wentToArtifactPanel(await ask);
    await expect(
      generatedImage(page, app),
      `модель "${label}" должна вернуть изменённое изображение (img в сообщении или подпись ` +
        `"доступно 7 дней"), а его нет${symptomHint(answer, artifactPanel)}; ответ модели: ${answer.slice(0, 300)}`,
    ).toBeVisible({ timeout: 60_000 });

  });

  test('модель Pro изменяет картинку, созданную в этом же чате', async ({ page }) => {
    requireSpendAllowed(); // two real generations in one conversation
    const app = new WebApp(page);
    const label = await selectProModel(page, app);

    // Step 1 — create a picture in the conversation (nothing attached).
    const ask1 = waitForAskResponse(page);
    await app.sendMessage('Нарисуй изображение: синий квадрат на белом фоне');
    const response1 = await ask1;
    await waitForGenerationDone(page);
    const created = (await lastMessage(page).innerText()).trim();
    expect(
      created,
      `вызов инструмента генерации не исполнился и попал в ответ как текст; ответ: ${created.slice(0, 300)}`,
    ).not.toMatch(RAW_TOOL_CALL);
    const createdArtifactPanel = await wentToArtifactPanel(response1);
    await expect(
      generatedImage(page, app),
      `модель "${label}" должна сначала создать изображение${symptomHint(created, createdArtifactPanel)}; ответ: ${created.slice(0, 300)}`,
    ).toBeVisible({ timeout: 120_000 });

    // Step 2 — ask to change THAT picture, attaching nothing. The model has to
    // pick the image out of the conversation history by itself; this is the real
    // user flow ("now rotate it") and is NOT covered by the upload-then-edit test.
    // Ask for a change whose RESULT IS VISIBLY DIFFERENT. Rotating a plain
    // square produces a byte-identical picture, and the model then reasonably
    // says "the result is identical, so no new file was created" — which looks
    // like a broken edit but is just a badly chosen fixture.
    // :visible — plain count() also counts a still-loading `<img class="hidden">`
    // the frontend keeps in the DOM, which would let this pass on a picture the
    // user cannot actually see yet.
    const imagesBefore = await page.locator('[data-chat-message-id] img:visible').count();
    const ask2 = waitForAskResponse(page);
    await app.sendMessage('Теперь сделай это изображение чёрно-белым и верни результат.');
    const response2 = await ask2;
    await waitForGenerationDone(page);

    const edited = (await lastMessage(page).innerText()).trim();
    expect(
      edited,
      `вызов инструмента правки не исполнился и попал в ответ как текст; ответ: ${edited.slice(0, 300)}`,
    ).not.toMatch(RAW_TOOL_CALL);
    const editedArtifactPanel = await wentToArtifactPanel(response2);
    await expect
      .poll(async () => page.locator('[data-chat-message-id] img:visible').count(), {
        message:
          `модель "${label}" должна изменить изображение ИЗ ИСТОРИИ ЧАТА (без нового вложения) ` +
          `и вернуть новое${symptomHint(edited, editedArtifactPanel)}; ответ: ${edited.slice(0, 300)}`,
        timeout: 120_000,
      })
      .toBeGreaterThan(imagesBefore);
  });
});
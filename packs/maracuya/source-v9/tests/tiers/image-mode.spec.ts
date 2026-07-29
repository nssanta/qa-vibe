import { test, expect, requireTierAuth, requireSpendAllowed, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';

/**
 * Image generation through the composer's dedicated «Изображение» mode — the way
 * Air and PLUS make pictures (PRO instead calls its own tool from plain text; see
 * tests/tiers/pro-image.spec.ts). The flow the product expects is: pick the tier's
 * model, switch the mode on, then ask.
 *
 * Retries are deliberately LEFT ON here. Live prod answers «Не удалось
 * сгенерировать изображение» now and then (reproduced by hand on 2026-07-27,
 * where a picture only came back on the third attempt). One attempt would look
 * like a hard defect; with retries the instability surfaces honestly in the
 * runner's [FLAKY] section instead of being hidden or overstated.
 *
 * Collected by web-air and web-plus only (excluded elsewhere in playwright.config.ts):
 * Free has its own image test with the lifetime-quota checks, and PRO does not use
 * this mode.
 */

/** Catalog label of the model to generate with, per tier. */
const MODEL_LABEL: Record<string, string> = { air: 'Air', plus: 'PLUS' };

/** Product's own failure text when generation did not go through. */
const GENERATION_ERROR = /не удалось сгенерировать изображение/i;

test.describe('tier · режим «Изображение» (Air/Plus)', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(300_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.startNewChat();
  });

  test('генерация картинки в режиме «Изображение» возвращает изображение', async ({ page }) => {
    requireSpendAllowed(); // a real image generation, costs money
    const app = new WebApp(page);
    const label = MODEL_LABEL[projectTier()]!;

    // Order matters: the mode is applied on top of the selected model.
    await app.ensureModel(label);
    await app.enableImageMode();
    await app.sendMessage('Сгенерируй изображение: енот на ракете в космосе');
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();

    const lastMessage = page.locator('[data-chat-message-id]').last();
    // .first() AFTER .or(): a successful generation renders BOTH the picture and
    // the caption, the union then resolves to two elements and strict mode throws
    // — swallowed by the .catch() below it looked like "nothing arrived" for the
    // full timeout while the image was plainly on screen.
    const picture = lastMessage.locator('img').first().or(app.imageReadyCaption()).first();

    // Either a picture arrives, or the product reports its own failure — wait for
    // whichever comes first instead of blindly timing out on the image locator.
    await expect(async () => {
      const done =
        (await picture.isVisible().catch(() => false)) ||
        GENERATION_ERROR.test(await lastMessage.innerText().catch(() => ''));
      expect(done, 'ждём картинку или сообщение об ошибке генерации').toBeTruthy();
    }).toPass({ timeout: 240_000, intervals: [2000] });

    const answer = (await lastMessage.innerText().catch(() => '')).trim();
    expect(
      answer,
      `модель "${label}" в режиме «Изображение» вернула ошибку генерации; ответ: ${answer.slice(0, 200)}`,
    ).not.toMatch(GENERATION_ERROR);
    await expect(
      picture,
      `модель "${label}" должна вернуть изображение (превью или подпись «доступно в течение 7 дней»); ` +
        `ответ: ${answer.slice(0, 200)}`,
    ).toBeVisible({ timeout: 30_000 });
  });
});

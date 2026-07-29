import { test, requireTierAuth, requireSpendAllowed, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { expectTierSeesImage } from '../../src/visionCheck';

/**
 * Vision: an image attached to a chat must actually be SEEN by the model. Runs on
 * the PAID tiers air/plus/pro here; the Free variant lives in free-features.spec
 * (ordered first so it takes its message from the daily quota before the image
 * and daily-message tests). Guests are excluded — they cannot attach files.
 */
test.describe('tier · зрение (изображение в чате)', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.skip(projectTier() === 'free', '[N/A] Free vision runs in free-features.spec (quota order)');
    test.setTimeout(180_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('тариф видит изображение, прикреплённое к чату', async ({ page }) => {
    requireSpendAllowed(); // sends a real message to a vision model
    await expectTierSeesImage(page);
  });
});

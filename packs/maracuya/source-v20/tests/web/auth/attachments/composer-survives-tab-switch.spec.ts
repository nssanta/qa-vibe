import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

/**
 * The composer must survive a sidebar round-trip while a file is attached.
 *
 * Reproduced by hand on live prod 2026-07-27 (PRO account, confirmed on dev too):
 * in a NEW chat, attach a file, go to the "Папки" tab, come back to "Чаты" — and
 * the whole input block unmounts. Not just the attachment: `document.forms` drops
 * to 0, the textarea and the send button are gone, and it never comes back. The
 * user cannot type, cannot send, cannot even see what they attached; only opening
 * some other existing chat brings the composer back.
 *
 * Measured, not inferred:
 *   attached           → forms 1, textarea 1, chip present
 *   on "Папки"         → forms 1, textarea 1, chip present
 *   back on "Чаты"     → forms 0, textarea 0, chip gone
 *   +8s                → still 0
 *
 * Scope of the defect, established by controls: it needs BOTH a virtual (unsent)
 * chat AND a pending attachment. In an already-materialised conversation the same
 * tab round-trip is harmless, and with no attachment the composer survives too.
 * That matches the product code — chat-main.tsx clears composer state from an
 * effect keyed on `virtualNewChatDraft?.clientId`, and a materialised chat has no
 * draft for `clearVirtualNewChatDraft()` to null out.
 *
 * Deliberately checks the composer itself rather than the outgoing request: this
 * flow never gets as far as sending, so there is no `ask` body to inspect.
 */

const FILE_NAME = 'e2e-composer-survival.txt';
// Real prose, not a one-liner: a file too small to chunk takes a different
// ingest path, and this test is about the composer, not about indexing.
const FILE_BODY = Array.from(
  { length: 12 },
  (_, i) => `Строка ${i + 1}: композер обязан пережить переключение вкладок с висящим вложением.`,
).join('\n');

test.describe('web · вложения · композер переживает переключение вкладок', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    test.setTimeout(180_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  // No requireSpendAllowed(): nothing is ever sent, so this costs no inference.
  test('файл, приложенный в новом чате, переживает уход на "Папки" и возврат на "Чаты"', async ({ page }) => {
    const app = new WebApp(page);
    // A NEW (still virtual) chat is part of the repro — see the file docstring.
    await app.startNewChat();

    const upload = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
      { timeout: 120_000 },
    );
    await app.chatFileInput().setInputFiles({
      name: FILE_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from(FILE_BODY, 'utf8'),
    });
    expect((await upload).ok(), 'загрузка файла должна пройти').toBeTruthy();

    // .first(): the name can render twice for a moment (progress row + chip).
    const chip = page.getByText(FILE_NAME, { exact: true }).first();
    await expect(chip, 'вложение должно появиться в поле ввода').toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 120_000 });

    // ── The round-trip. Leaving is harmless; it is the RETURN that kills it. ──
    // Each hop is CONFIRMED by a control that only exists on the destination tab,
    // not just clicked: the composer stays visible on either tab, so asserting on
    // it cannot tell "switched" from "the click did nothing". A first version of
    // this test only clicked and passed on prod while the defect reproduced by
    // hand — the clicks had not landed and the round-trip never happened.
    await app.sidebarTab('Папки').click();
    await expect(
      page.getByRole('button', { name: 'Новая папка' }).first(),
      'клик по "Папки" должен реально открыть вкладку папок',
    ).toBeVisible({ timeout: 20_000 });
    await expect(app.composer(), 'на вкладке "Папки" композер ещё жив').toBeVisible({ timeout: 20_000 });

    await app.sidebarTab('Чаты').click();
    await expect(
      app.newChatButton(),
      'клик по "Чаты" должен реально вернуть на вкладку чатов',
    ).toBeVisible({ timeout: 20_000 });

    await expect(
      app.composer(),
      'после возврата на "Чаты" поле ввода исчезло целиком — с висящим вложением ' +
        'в новом чате размонтируется весь композер, отправить уже нечем. ' +
        'Данные при этом целы: черновик остаётся в списке чатов как "New chat", ' +
        'и клик по нему возвращает и поле ввода, и вложение — но сам пользователь ' +
        'видит пустой экран и об этом обходном пути не знает',
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      chip,
      'вложение должно остаться прикреплённым после возврата на вкладку "Чаты"',
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.locator('[data-state="send"]'),
      'кнопка отправки должна остаться на месте после возврата на вкладку "Чаты"',
    ).toBeVisible({ timeout: 20_000 });
  });
});

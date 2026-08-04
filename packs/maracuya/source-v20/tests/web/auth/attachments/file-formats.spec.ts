import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';

/**
 * Composer attachment format/size checks against the REAL backend on live prod.
 *
 * B1 (drag-and-drop of an unsupported format) is expected GREEN: the drop path
 * runs `extractDroppedFiles`, which filters a synthetic drop's flat file list
 * by extension — a real OS drag populates `webkitGetAsEntry()`, a scripted
 * DataTransfer does not, so the code falls back to the flat-list/extension
 * filter and reports the skipped count via the `notebook.filesSkipped` notice.
 *
 * B2 (the SAME unsupported file through the picker button/input) asserts what B1
 * does: the notice must appear and the file must not attach.
 *
 * History, because it explains the assertion's shape. On 2026-07-29 the picker
 * path had NO programmatic check at all — only the `accept` attribute, a
 * browser-level hint that a scripted attach bypasses outright — so an `.mp4`
 * landed in the composer as "MP4 1KB" and reached `POST /files/upload/bulk`
 * → 201, i.e. it was stored. Fixed on prod by 2026-07-30: the file is now
 * rejected and never uploaded. The notice text differs per path and that is
 * fine — the picker says "Неподдерживаемый формат: MP4", the drop path says
 * "N файлов пропущено (неподдерживаемый формат)" — so the assertion matches
 * their common part instead of one exact wording (matching only the drop-path
 * wording made this test red on an already fixed product).
 *
 * Still open on the backend: file-service accepts any format when called
 * directly (checked 2026-07-29: mp4 and exe both → 201), so the guard is
 * frontend-only.
 *
 * B3 (a 101MB file) checks the MAX_FILE_SIZE=100MB guard in `uploadAndStore`
 * (chat-main.tsx:754-759), including proof that the oversized file never
 * reaches the network (no `POST /files/upload/bulk`).
 */

/**
 * `.mp4` вместо `.exe`: тот же результат (видео и аудио в белом списке
 * отсутствуют целиком), но это живой пользовательский случай, а не экзотика —
 * репорт по нему читается однозначно. Проверено на проде: содержимое файла
 * продукт не читает вообще, поэтому заглушка внутри роли не играет.
 */
const BLOCKED_FILE_NAME = 'e2e-blocked.mp4';
const BLOCKED_FILE_MIME = 'video/mp4';

/**
 * i18n key `notebook.filesSkipped` (maracuya_web src/i18n/locales/ru/chat.json)
 * pluralizes by count: `_one` → "файл пропущен", `_few` → "файла пропущено",
 * `_many` → "файлов пропущено" — always followed by the fixed
 * "(неподдерживаемый формат)" explanation. Dropping exactly one file renders
 * the `_one` form, but all three are matched so this stays robust to any
 * future copy/pluralization tweak.
 */
const FORMAT_SKIP_NOTICE = /\d+\s+файл(?:а|ов)?\s+пропущен[оы]?\s*\(неподдерживаемый формат\)/i;

/**
 * Отказ по формату НА ЛЮБОМ пути. Тексты у двух путей разные и это нормально:
 * перетаскивание показывает "N файлов пропущено (неподдерживаемый формат)"
 * (`notebook.filesSkipped`), а кнопка выбора файла — "Неподдерживаемый формат:
 * MP4" (проверено на проде 2026-07-30, после того как фильтр добавили и на
 * путь кнопки). Матчится общая часть, иначе тест краснел бы на исправленном
 * продукте только из-за другой формулировки.
 */
const FORMAT_REJECTED_NOTICE = /неподдерживаемый формат/i;

test.describe('web · формат и размер вложений', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('перетаскивание файла неподдерживаемого формата отклоняется', async ({ page }) => {
    const app = new WebApp(page);
    await app.startNewChat();

    // A plain `{ dataTransfer: {...} }` object would be JSON-cloned across the
    // CDP boundary and lose its File — evaluateHandle keeps a real, live
    // in-page DataTransfer/File pair that dispatchEvent can reuse as-is.
    const dataTransfer = await page.evaluateHandle((fileName: string) => {
      const dt = new DataTransfer();
      const file = new File(['e2e unsupported-format probe'], fileName, { type: 'video/mp4' });
      dt.items.add(file);
      return dt;
    }, BLOCKED_FILE_NAME);

    try {
      // The composer's drop handler is bound on `window` (chat-main.tsx:1893);
      // drag/drop events bubble, so dispatching the sequence on <body> reaches
      // it without needing to target a specific drop-zone element.
      await page.dispatchEvent('body', 'dragenter', { dataTransfer });
      await page.dispatchEvent('body', 'dragover', { dataTransfer });
      await page.dispatchEvent('body', 'drop', { dataTransfer });

      await expect(
        page.getByText(FORMAT_SKIP_NOTICE).first(),
        '.mp4 не входит в белый список расширений (fileAccepts.ts) — перетаскивание должно показать уведомление ' +
          '"N файлов пропущено (неподдерживаемый формат)"',
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        page.getByText(BLOCKED_FILE_NAME),
        'файл неподдерживаемого формата не должен попасть в композер при перетаскивании',
      ).toHaveCount(0);
    } finally {
      await dataTransfer.dispose();
    }
  });

  test('через кнопку выбора файла неподдерживаемый формат отклоняется с уведомлением', async ({ page }) => {
    const app = new WebApp(page);
    await app.startNewChat();

    await app.chatFileInput().setInputFiles({
      name: BLOCKED_FILE_NAME,
      mimeType: BLOCKED_FILE_MIME,
      buffer: Buffer.from('e2e unsupported-format probe', 'utf-8'),
    });

    // KNOWN GAP — see the file docstring above. Same expectation as the
    // drag-and-drop path: an unsupported format must raise the
    // "неподдерживаемый формат" notice and must not become an attachment.
    // Today the picker path has no programmatic check anywhere (not in
    // handleFileInput, not in file-service), only the browser-level `accept`
    // hint that a scripted attach bypasses — so no notice appears and the file
    // goes through. These assertions state the correct/desired behaviour and
    // fail until the product closes that gap; that is not a broken test.
    await expect(
      page.getByText(FORMAT_REJECTED_NOTICE).first(),
      'при выборе .mp4 через кнопку должно появиться уведомление об отклонении по формату ' +
        '("Неподдерживаемый формат: MP4" у кнопки, "N файлов пропущено (неподдерживаемый формат)" ' +
        'у перетаскивания) — иначе файл отсеивается молча и пользователь не понимает, почему он не прикрепился',
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText(BLOCKED_FILE_NAME),
      'файл .mp4 не должен прикрепляться через кнопку выбора файла',
    ).toHaveCount(0);
  });

  test('файл больше 100 МБ отклоняется с понятной ошибкой', async ({ page }) => {
    test.setTimeout(300_000); // writing + attaching a 101MB file is not instant
    const app = new WebApp(page);
    await app.startNewChat();

    // `.txt`, НЕ `.bin`: с 2026-07-29 формат проверяется и на пути кнопки, а
    // `.bin` в белый список не входит — такой файл отсеивался по ФОРМАТУ раньше,
    // чем дело доходило до лимита размера, и тест про размер молча проверял не
    // то. Расширение обязано быть разрешённым, иначе проверка размера
    // недостижима.
    const oversizePath = join(tmpdir(), `e2e-oversize-${Date.now()}.txt`);
    // Written straight to disk instead of held as an in-memory Buffer for the
    // whole test — setInputFiles(path) reads it from disk, so there is no
    // reason to keep a 101MB buffer alive in the process the whole time.
    writeFileSync(oversizePath, Buffer.alloc(101 * 1024 * 1024));

    const uploadRequests: string[] = [];
    const captureUpload = (req: Request): void => {
      if (req.method() === 'POST' && /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(req.url()).pathname)) {
        uploadRequests.push(req.url());
      }
    };
    page.on('request', captureUpload);

    try {
      await app.chatFileInput().setInputFiles(oversizePath);

      await expect(
        page.getByText('Размер файла превышает лимит в 100 МБ', { exact: false }).first(),
        'файл 101МБ превышает MAX_FILE_SIZE=100МБ (chat-main.tsx:697-702) — должно появиться уведомление о превышении лимита',
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        page.getByText(/e2e-oversize-.*\.txt/),
        'файл сверх лимита размера не должен появиться как вложение в композере',
      ).toHaveCount(0);

      // uploadAndStore checks file.size > MAX_FILE_SIZE BEFORE calling the
      // upload API (chat-main.tsx:754-759) — the oversized file must never
      // hit the wire, not just fail to render as an attachment.
      expect(
        uploadRequests,
        `файл сверх лимита не должен уходить на /files/upload/bulk, но запрос был: ${uploadRequests.join(', ')}`,
      ).toHaveLength(0);
    } finally {
      page.off('request', captureUpload);
      rmSync(oversizePath, { force: true });
    }
  });
});

import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { WebApp } from '../../../../src/selectors/web';
import { FoldersPanel, deleteStaleFolders } from '../../../../src/selectors/folders';

/**
 * Лимиты батча загрузки файлов в папку (notebook), проверено на живом проде
 * 2026-08-04 против кода maracuya_web `src/lib/fileUploadLimits.ts` +
 * `NotebookEditModal.tsx` (~строка 709, `processFiles`).
 *
 * Оба лимита проверяются в обработчике выбора файлов ДО любой сетевой
 * загрузки (`validateFileUploadBatch`, раньше тарифной квоты хранилища), а не
 * на бэкенде — поэтому тесты дёшевы: реального аплоада ни в одном из них не
 * происходит, что подтверждается отсутствием `POST /files/upload/bulk`.
 *
 * Порядок проверок в продукте (processFiles): формат файла → RAG-processing
 * гейт активной папки → дедуп по контенту (SHA-256, fileDuplicates.ts) →
 * батч-лимиты (`tooManyFiles` / `totalSizeTooLarge`) → тарифная квота
 * хранилища. Оба теста ниже используют новый (пустой) диалог создания папки,
 * поэтому RAG-гейт и тарифная квота не участвуют — единственное, что может
 * помешать дойти до батч-лимита, это дедуп на третьем шаге (см. комментарий
 * у FILE_COUNT ниже).
 */
test.describe('web · папки · лимиты загрузки файлов', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  // Тесты ничего не создают (сохранение никогда не вызывается), но чужой
  // прерванный прогон может оставить мусор — подчищаем его best-effort, как
  // это делает folder-crud.spec.ts.
  test.afterEach(async ({ page }) => {
    await deleteStaleFolders(page).catch(() => {});
  });

  /** Уведомление об ошибке — портал в body, Notification.tsx: `.notification-toast` + класс типа. */
  function errorToast(page: import('@playwright/test').Page, text: string | RegExp) {
    return page.locator('.notification-toast.error').filter({ hasText: text });
  }

  /** Слушатель `POST /files/upload/bulk` — лимитный батч не должен уйти в сеть вообще. */
  function trackUploadRequests(page: import('@playwright/test').Page): { urls: string[]; stop: () => void } {
    const urls: string[] = [];
    const onRequest = (req: Request): void => {
      if (req.method() === 'POST' && /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(req.url()).pathname)) {
        urls.push(req.url());
      }
    };
    page.on('request', onRequest);
    return { urls, stop: () => page.off('request', onRequest) };
  }

  test('больше 500 файлов за раз отклоняется без загрузки на сервер', async ({ page }) => {
    test.setTimeout(120_000);
    const folders = new FoldersPanel(page);

    // 501 файл, ПО БУФЕРАМ В ПАМЯТИ (а не файлам на диске), с ASCII-именами.
    // Почему буферы: 501 файла на диске в системном %TEMP% — это 501 запись
    // мусора, который нужно чистить, а на Windows каждый путь ещё и считается
    // в лимит 260 символов на полный путь (см. CLAUDE.md набора, раздел 1);
    // при падении теста до `finally` эти файлы остались бы лежать в %TEMP%.
    // Буферы живут только в памяти процесса и исчезают сами.
    //
    // Контент каждого файла — уникальная строка (номер файла), НЕ один и тот
    // же байт на все 501: `processFiles` в NotebookEditModal.tsx ДО проверки
    // батч-лимита прогоняет выбор через `splitDuplicateFiles`
    // (src/lib/fileDuplicates.ts), которая считает SHA-256 всего контента и
    // отбрасывает файлы с одинаковым хэшем как дубликаты. Одинаковый 1 байт
    // на всех 501 файлах схлопнул бы выбор до одного уникального файла и
    // тест никогда не добрался бы до лимита в 500 — проверено чтением этого
    // файла 2026-08-04.
    const FILE_COUNT = 501;
    const files = Array.from({ length: FILE_COUNT }, (_, i) => ({
      name: `e2e-nb-limit-${String(i + 1).padStart(3, '0')}.txt`,
      mimeType: 'text/plain',
      buffer: Buffer.from(String(i + 1)),
    }));

    const upload = trackUploadRequests(page);
    try {
      await folders.open();
      await folders.openCreateDialog();

      await folders.dialog().locator('input[type="file"]').setInputFiles(files);

      await expect(
        errorToast(page, 'Можно загрузить до 500 файлов за раз'),
        'выбор 501 файла должен показать тост о лимите "Можно загрузить до 500 файлов за раз" ' +
          '(fileUploadTooManyFiles, chat.json) — validateFileUploadBatch срабатывает ДО сети',
      ).toBeVisible({ timeout: 20_000 });

      expect(
        upload.urls,
        `батч свыше 500 файлов не должен уходить на /files/upload/bulk, но запрос был: ${upload.urls.join(', ')}`,
      ).toHaveLength(0);

      // Диалог закрываем без сохранения — папка не должна создаться вообще,
      // Save в этом сценарии никогда не нажимался.
      await page.keyboard.press('Escape');
      await expect(folders.dialog(), 'диалог должен закрыться по Escape без создания папки').toBeHidden({
        timeout: 10_000,
      });
    } finally {
      upload.stop();
    }
  });

  test('суммарный размер файлов больше 100 МБ отклоняется без загрузки на сервер', async ({ page }) => {
    test.setTimeout(300_000); // запись 101MB на диск + выбор файла на живом проде — не мгновенно
    const folders = new FoldersPanel(page);

    // Один файл на 101 МБ пишем НА ДИСК через node:fs (как файл больше 100 МБ
    // в attachments/file-formats.spec.ts), а не держим 101-мегабайтный Buffer
    // в памяти процесса всё время теста — setInputFiles(path) сам читает файл
    // с диска. `.txt` — разрешённое расширение (fileAccepts.ts), иначе файл
    // отсеялся бы по ФОРМАТУ раньше, чем дело дойдёт до проверки размера.
    //
    // Пер-файлового лимита в этой модалке НЕТ (проверено чтением
    // NotebookEditModal.tsx 2026-08-04: единственные проверки размера —
    // батчевые FILE_UPLOAD_MAX_FILES / FILE_UPLOAD_MAX_TOTAL_BYTES, в отличие
    // от композера чата, где есть MAX_FILE_SIZE=100МБ на один файл) — поэтому
    // один файл в 101 МБ сам по себе не блокируется как "слишком большой
    // файл", а даёт именно ошибку СУММАРНОГО размера батча.
    const oversizePath = join(tmpdir(), `e2e-nb-oversize-${Date.now()}.txt`);
    writeFileSync(oversizePath, Buffer.alloc(101 * 1024 * 1024));

    const upload = trackUploadRequests(page);
    try {
      await folders.open();
      await folders.openCreateDialog();

      await folders.dialog().locator('input[type="file"]').setInputFiles(oversizePath);

      await expect(
        errorToast(page, 'Суммарный размер файлов должен быть до 100 МБ'),
        'файл на 101МБ должен показать тост о лимите "Суммарный размер файлов должен быть до 100 МБ" ' +
          '(fileUploadTotalTooLarge, chat.json) — суммарный лимит FILE_UPLOAD_MAX_TOTAL_BYTES=100МБ',
      ).toBeVisible({ timeout: 60_000 });

      expect(
        upload.urls,
        `файл сверх суммарного лимита не должен уходить на /files/upload/bulk, но запрос был: ${upload.urls.join(', ')}`,
      ).toHaveLength(0);

      await page.keyboard.press('Escape');
      await expect(folders.dialog(), 'диалог должен закрыться по Escape без создания папки').toBeHidden({
        timeout: 10_000,
      });
    } finally {
      upload.stop();
      rmSync(oversizePath, { force: true });
    }
  });
});

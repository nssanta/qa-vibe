import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

interface UploadedRecord {
  id?: string;
  file_id?: string;
  name?: string;
}

/**
 * Перетаскивание файлов в чат работает так же, как кнопка выбора файла.
 * Заказано тестировщиком 2026-08-03.
 *
 * Соседний file-formats.spec.ts проверяет перетаскивание только с ОТКАЗОМ (mp4
 * не того формата). Здесь — положительная сторона: несколько поддерживаемых
 * файлов, брошенных в окно, загружаются, показываются чипами в композере и
 * реально уезжают в запрос вместе с сообщением. Проверено на проде 2026-08-03:
 * три .txt прикрепились, диалог папки не открывался (три файла в пределах
 * квоты платного тарифа).
 *
 * ЧЕГО ЗДЕСЬ НЕТ: перетаскивания ПАПКИ из проводника. Фронт обходит её через
 * `webkitGetAsEntry` (notebookFolderDrop.ts), а этот API браузер наполняет
 * только при настоящем drag-n-drop от операционной системы; подделка проверяла
 * бы саму подделку, а не продукт. Папку проверяем руками — решено с
 * тестировщиком 2026-08-03.
 */

const DROPPED_FILES = ['e2e-drop-1.txt', 'e2e-drop-2.txt', 'e2e-drop-3.txt'] as const;

test.describe('web · вложения · перетаскивание файлов', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    test.setTimeout(180_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('перетащенные файлы прикрепляются и уезжают в запрос', async ({ page }) => {
    // Сообщение реально отправляется: только так видно, что файл уехал в теле
    // запроса, а не просто нарисовался чипом.
    requireSpendAllowed();
    const app = new WebApp(page);
    await app.startNewChat();

    // Живой DataTransfer внутри страницы: обычный объект потерял бы File при
    // переносе через CDP (то же решение, что в file-formats.spec.ts).
    const dataTransfer = await page.evaluateHandle((names: readonly string[]) => {
      const dt = new DataTransfer();
      for (const name of names) {
        dt.items.add(new File([`e2e drag-n-drop probe: ${name}\n`], name, { type: 'text/plain' }));
      }
      return dt;
    }, DROPPED_FILES);

    // Идентичность файлов берём из ответов загрузки, а не из имён: иначе тест
    // примет запрос, куда уехал чужой файл с тем же названием.
    //
    // Слушаем ВСЕ ответы, а не ждём один: перетащенные файлы фронт грузит
    // отдельными запросами `files/upload/bulk` — по одному на файл (проверено
    // 2026-08-03: три файла = три запроса), и ожидание единственного ответа
    // видело только первый.
    const records: UploadedRecord[] = [];
    page.on('response', (response) => {
      if (response.request().method() !== 'POST') return;
      if (!/\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname)) return;
      void response
        .json()
        .then((json: unknown) => {
          const details = (json as { details?: unknown })?.details;
          if (Array.isArray(details)) records.push(...(details as UploadedRecord[]));
          else if (Array.isArray(json)) records.push(...(json as UploadedRecord[]));
          else if (json) records.push(json as UploadedRecord);
        })
        .catch(() => {
          /* тело не JSON — идентичность просто останется непроверенной */
        });
    });

    try {
      // Обработчик дропа висит на window (chat-main.tsx), события всплывают —
      // последовательности на <body> достаточно.
      await page.dispatchEvent('body', 'dragenter', { dataTransfer });
      await page.dispatchEvent('body', 'dragover', { dataTransfer });
      await page.dispatchEvent('body', 'drop', { dataTransfer });

      for (const name of DROPPED_FILES) {
        await expect(
          page.getByText(name, { exact: true }).first(),
          `перетащенный файл "${name}" должен появиться чипом в композере`,
        ).toBeVisible({ timeout: 30_000 });
      }

      // Все три файла должны быть подтверждены бэкендом — по одному ответу на
      // файл. Ждём поллингом: ответы приходят параллельно чипам.
      await expect
        .poll(() => records.length, {
          message: `бэкенд должен подтвердить все ${DROPPED_FILES.length} перетащенных файла`,
          timeout: 30_000,
        })
        .toBeGreaterThanOrEqual(DROPPED_FILES.length);

      // Индикатор процента не должен зависнуть — иначе файл «прикрепился»
      // только визуально, а загрузка не закончилась.
      await expect(
        page.getByText(/^\d+%$/),
        'индикатор загрузки не должен оставаться на экране после того, как файлы загрузились',
      ).toHaveCount(0, { timeout: 30_000 });

      // Главное: файлы реально уходят с сообщением, а не только рисуются.
      const askRequest = page.waitForRequest(
        (request) =>
          request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
        { timeout: 60_000 },
      );
      await app.sendMessage('Файлы приложены перетаскиванием.');
      const body = (await askRequest).postData() ?? '';
      for (const record of records) {
        const id = record.id ?? record.file_id ?? '';
        const carried = (id && body.includes(id)) || (!!record.name && body.includes(record.name));
        expect(
          carried,
          `файл "${record.name ?? id}" должен уехать в теле запроса ask — иначе перетаскивание рисует чип, ` +
            'но файл не отправляет',
        ).toBeTruthy();
      }
    } finally {
      await dataTransfer.dispose();
    }
  });
});

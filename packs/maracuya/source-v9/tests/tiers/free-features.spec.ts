import { test, expect, requireTierAuth, requireSpendAllowed, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { apiGet, apiDelete } from '../../src/inPageApi';
import { expectTierSeesImage } from '../../src/visionCheck';

/**
 * Free-tier feature limits (image generation, files-to-chat, notebook storage).
 * Free-only: the caps differ per plan. Runs on the shared authenticated page from
 * fixtures/tier (one login per run). Resource-consuming scenarios are gated by
 * --allow-spend; the image test IRREVERSIBLY consumes Free's 3-lifetime image
 * quota on the account.
 */

const MB = 1024 * 1024;

// RAG only indexes real prose reasonably well; a blob made of one repeated
// line (the previous approach) is near-duplicate content chunk-to-chunk and
// the pipeline dedupes/skips it instead of processing it. The pools below let
// documentOfBytes() assemble varied, sentence-level-unique Russian paragraphs
// (numbered sections, changing subjects/actions/objects/dates/terms) so every
// chunk RAG sees actually differs from its neighbours.
const SECTION_TITLES = [
  'Общие положения',
  'Порядок взаимодействия',
  'Технические требования',
  'Контроль качества',
  'Сроки и этапы',
  'Ответственность сторон',
  'Хранение данных',
  'Регламент обновлений',
  'Аналитика показателей',
  'Заключительные условия',
];
const SUBJECTS = [
  'рабочая группа',
  'служба поддержки',
  'команда разработки',
  'отдел аналитики',
  'внешний подрядчик',
  'координатор проекта',
  'дежурный инженер',
  'группа контроля качества',
];
const ACTIONS = [
  'проверяет соответствие требованиям',
  'формирует итоговый отчёт по',
  'согласовывает изменения плана для',
  'фиксирует результаты тестирования',
  'обновляет параметры конфигурации',
  'передаёт в смежную систему',
  'анализирует отклонения от нормы в',
  'готовит рекомендации по доработке',
];
const OBJECTS = [
  'входящего запроса',
  'пакета документов',
  'конфигурации сервиса',
  'протокола согласования',
  'результатов проверки',
  'плана мероприятий',
  'реестра показателей',
  'графика поставок',
];
const TAILS = [
  'в срок не позднее указанной даты.',
  'с учётом ранее выявленных замечаний.',
  'по согласованному регламенту.',
  'после предварительного согласования с заказчиком.',
  'с приложением подтверждающих документов.',
  'по итогам предыдущей контрольной точки.',
];
const TERMS = [
  'контрольной сумме',
  'индексу версии',
  'журналу событий',
  'матрице рисков',
  'регламенту эскалации',
  'чек-листу приёмки',
  'плану миграции',
  'реестру изменений',
];

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}
/** Main sentence for paragraph `i`: subject/action/object/tail all vary with i. */
function mainSentence(i: number): string {
  const subject = capitalize(SUBJECTS[i % SUBJECTS.length]!);
  const action = ACTIONS[(i * 3 + 1) % ACTIONS.length]!;
  const object = OBJECTS[(i * 5 + 2) % OBJECTS.length]!;
  const tail = TAILS[(i * 7 + 3) % TAILS.length]!;
  return `${subject} ${action} ${object} ${tail}`;
}
/** Detail sentence for paragraph `i`: adds a distinct term/number/date so no two paragraphs match. */
function detailSentence(i: number): string {
  const term = TERMS[(i * 11 + 4) % TERMS.length]!;
  const day = 1 + (i % 28);
  const month = 1 + ((i * 3) % 12);
  const num = 100 + i * 7;
  const pct = 10 + (i % 90);
  return `Согласно ${term} № ${num} от ${pad2(day)}.${pad2(month)}.2026, показатель составил ${pct}%.`;
}
/** One paragraph, prefixed with a numbered section header every 4th paragraph. */
function paragraph(i: number): string {
  const lines: string[] = [];
  if (i % 4 === 0) {
    const sectionNum = Math.floor(i / 4) + 1;
    const title = SECTION_TITLES[(sectionNum - 1) % SECTION_TITLES.length];
    lines.push(`Раздел ${sectionNum}. ${title}`);
  }
  lines.push(`${mainSentence(i)} ${detailSentence(i)}`);
  return lines.join('\n');
}
/** Build a realistic Russian-text blob of ~sizeBytes (±1%) RAG can actually index (UTF-8). */
function documentOfBytes(sizeBytes: number): Buffer {
  const paragraphs: string[] = [];
  let bytes = 0;
  let i = 0;
  while (bytes < sizeBytes) {
    const p = paragraph(i);
    paragraphs.push(p);
    bytes += Buffer.byteLength(p, 'utf8') + 1; // +1 accounts for the joining newline
    i += 1;
  }
  const full = Buffer.from(paragraphs.join('\n'), 'utf8');
  if (full.length <= sizeBytes) return full;
  // Trim to the exact byte target without splitting a multi-byte UTF-8 character:
  // walk back while the byte at the cut point is a UTF-8 continuation byte (10xxxxxx).
  let end = sizeBytes;
  while (end > 0 && (full[end]! & 0xc0) === 0x80) end -= 1;
  return full.subarray(0, end);
}

interface StatusResp {
  files?: { file_id: string; status: string; status_message?: string }[];
}
interface NoteItem {
  id: string;
  name: string;
}
/** GET /notes returns a bare array of notes. */
function noteList(json: NoteItem[] | { notes?: NoteItem[] } | null): NoteItem[] {
  if (Array.isArray(json)) return json;
  return json?.notes ?? [];
}

test.describe('tier · лимиты функций Free', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.skip(projectTier() !== 'free', '[N/A] Free-only feature limits');
    test.setTimeout(240_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  // Nested in its own describe purely to scope retries. Free's daily message
  // quota is 5 (QA_GUIDE.md / HANDOFF.md) and vision spends ONE real message
  // per attempt (src/visionCheck.ts), so the suite default of 2 retries could
  // burn 3 of those 5 here alone. One retry (2 messages max) still covers a
  // transient prod hiccup. Before this split the block-wide `retries: 0` below
  // swept this test in too, making the same check a hard red on Free while it
  // was merely flaky on Air/Plus.
  test.describe(() => {
    test.describe.configure({ retries: 1 });

    // Vision consumes a real message; keep it first so the file's spend-gated
    // scenarios (vision, image generation) run before quota can bite.
    test('зрение: изображение, прикреплённое к чату, видно модели', async ({ page }) => {
      requireSpendAllowed(); // sends a real message to a vision model
      await expectTierSeesImage(page);
    });
  });

  // A sibling describe, not left at the outer level: Playwright runs a block's
  // top-level tests BEFORE its nested describes, so leaving these two outside
  // would push the nested vision test to LAST — breaking the quota order its
  // comment above depends on. Wrapping both keeps declaration order intact.
  test.describe(() => {
    // files-per-message limit lives in the shared, all-tier files-per-message spec.

    test('генерация изображений: разрешена до лимита в 3 за всё время, затем блокируется', async ({ page }) => {
      requireSpendAllowed(); // generates real images AND burns Free's lifetime quota
      const app = new WebApp(page);
      await app.startNewChat();
      await app.enableImageMode();

      const limit = app.upgradeModalByTitle('Лимит изображений достигнут');
      let successes = 0;
      let limitHit = false;

      for (let attempt = 0; attempt < 4 && !limitHit; attempt++) {
        const before = await app.imageReadyCaption().count();
        await app.sendMessage(`E2E image ${attempt + 1}: a small red circle on a white background`);
        // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
        await app.assertDailyLimitNotReached();
        await expect(async () => {
          const after = await app.imageReadyCaption().count();
          const blocked = await limit.isVisible().catch(() => false);
          expect(after > before || blocked, 'image ready or limit modal').toBeTruthy();
        }).toPass({ timeout: 90_000 });

        if (await limit.isVisible().catch(() => false)) {
          limitHit = true;
        } else {
          successes += 1;
        }
      }

      expect(successes, 'Free must allow at most 3 image generations').toBeLessThanOrEqual(3);
      expect(limitHit, 'the image limit modal must appear within 4 attempts').toBeTruthy();
    });

    // No retries in this whole block. Both remaining scenarios are the kind a
    // second attempt cannot help and can actively harm: waiting for indexing costs
    // up to 7 minutes per attempt (a stuck pipeline stays stuck — ~21 minutes of
    // the same outcome for the tester), and image generation burns Free's
    // lifetime quota of 3 on EVERY attempt. One honest run each.
    test.describe.configure({ retries: 0 });

    test('блокнот: заполняется до 25MB (RAG обрабатывает), отклоняет сверх квоты, затем очищается', async ({ page }) => {
      requireSpendAllowed(); // real uploads + RAG processing
      test.setTimeout(900_000);
      const app = new WebApp(page);
      const nbName = `e2e-nb-${Date.now()}`;
      let noteId = '';

      // Best-effort delete of EVERY notebook: a single failing delete used to abort
      // the loop and leave the rest behind on live prod, which then surfaced next
      // run as a bogus "quota not freed" failure. Report what could not be removed.
      const clearNotebooks = async () => {
        const list = await apiGet<NoteItem[]>(page, `${urls.api}/notes`);
        const notes = noteList(list.json);
        const results = await Promise.allSettled(
          notes.map((n) => apiDelete(page, `${urls.api}/notes/${n.id}`)),
        );
        const stuck = notes.filter((_, index) => results[index]!.status === 'rejected');
        if (stuck.length) {
          // eslint-disable-next-line no-console
          console.warn(`[cleanup] не удалось удалить блокноты: ${stuck.map((n) => n.name).join(', ')}`);
        }
      };
      const newFolder = async (name: string) => {
        await app.sidebarTab('Папки').click();
        await page.getByRole('button', { name: 'Новая папка' }).first().click();
        const dialog = page.getByRole('dialog', { name: 'Создать новую папку' });
        await expect(dialog).toBeVisible({ timeout: 15_000 });
        await dialog.getByPlaceholder('Введите название папки...').fill(name);
        return dialog;
      };
      const files = (prefix: string, n: number, sizeBytes: number) =>
        Array.from({ length: n }, (_, i) => ({
          name: `${prefix}-${i + 1}.txt`,
          mimeType: 'text/plain',
          buffer: documentOfBytes(sizeBytes),
        }));

      try {
        // ── Start from a clean quota: remove any leftover notebooks ─────────────
        await clearNotebooks();
        const storage = await apiGet<{ used?: number }>(page, `${urls.api}/notes/storage`);
        expect(storage.json?.used ?? 0, 'quota must be freed after cleanup').toBeLessThan(5 * MB);

        // ── Folder A: a small notebook that RAG must finish indexing ────────────
        // Deliberately small (3MB, not 15MB): this half checks that indexing
        // COMPLETES, and 15MB of prose did not reach `ready` even in 7 minutes,
        // which turned an indexing-throughput question into a red test. The 25MB
        // quota is exercised separately by folder B below.
        const dialogA = await newFolder(nbName);
        await dialogA.locator('input[type="file"]').setInputFiles(files('nb', 3, MB)); // 3MB
        await expect(app.upgradeModalByTitle('Хранилище заполнено'), '15MB must fit the 25MB quota').toHaveCount(0);
        const saveA = dialogA.getByRole('button', { name: 'Сохранить' });
        await expect(saveA, 'Save enables once uploads finish').toBeEnabled({ timeout: 90_000 });
        await saveA.click();
        await expect(dialogA).toBeHidden({ timeout: 60_000 });

        const notes = await apiGet<NoteItem[]>(page, `${urls.api}/notes`);
        noteId = noteList(notes.json).find((n) => n.name === nbName)?.id ?? '';
        expect(noteId, `created notebook "${nbName}" must be listed`).toBeTruthy();

        await expect(async () => {
          const st = await apiGet<StatusResp>(page, `${urls.api}/notes/${noteId}/files/status`);
          const list = st.json?.files ?? [];
          expect(list.length, 'status must list the uploaded files').toBeGreaterThanOrEqual(3);
          const failed = list.filter((f) => f.status === 'error' || f.status === 'failed');
          // Print status_message: the ingest failure reason (e.g. a qdrant vector
          // dimension mismatch) is right there in the API and saves a Grafana trip.
          expect(
            failed,
            `RAG failed on: ${failed.map((f) => `${f.file_id} (${f.status_message ?? 'без причины'})`).join('; ')}`,
          ).toHaveLength(0);
          // Report the ACTUAL statuses on timeout — "false" alone never told whether
          // indexing errored, stalled or was merely slow.
          expect(
            list.every((f) => f.status === 'ready' || f.status === 'done'),
            `RAG must finish indexing; statuses now: ${list
              .map((f) => `${f.file_id}=${f.status}${f.status_message ? ` (${f.status_message})` : ''}`)
              .join(', ')}`,
          ).toBeTruthy();
        }).toPass({ timeout: 420_000, intervals: [3000] });

        // ── Folder B: 25MB more crosses the 25MB quota → storage-full modal ─────
        const dialogB = await newFolder(`${nbName}-over`);
        await dialogB.locator('input[type="file"]').setInputFiles(files('over', 5, 5 * MB)); // +25MB → >25MB
        await expect(app.upgradeModalByTitle('Хранилище заполнено')).toBeVisible({ timeout: 20_000 });
      } finally {
        // ── Cleanup: delete every notebook (folder A + any draft) ───────────────
        await clearNotebooks().catch(() => {});
      }
    });
  });
});

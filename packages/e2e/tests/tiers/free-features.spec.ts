import { resolve } from "node:path";
import {
  test,
  expect,
  requireTier,
  requireSpendAllowed,
  projectTier,
} from "../../src/fixtures/web";
import { ChatPage } from "../../src/pages";
import { rootDir, urls } from "../../src/config";
import { annotateScenario } from "../../src/fixtures/scenario";
import { meta } from "./free-features.meta";

annotateScenario(test, meta);

/**
 * Лимиты функций тарифа Free (генерация изображений, файлы в блокнот) — Free
 * специфичны, у остальных тарифов другие квоты. Гоняется только под проектом
 * web-free (самоскип на остальных в `beforeEach`). Ресурсозатратные сценарии
 * гейтятся `requireSpendAllowed()`; тест генерации изображений НЕОБРАТИМО
 * тратит пожизненную квоту в 3 изображения аккаунта Free.
 *
 * Vision-подтест зеркалит `tests/tiers/vision.spec.ts`, но именно для Free —
 * тот спек Free сознательно не покрывает (см. его `.meta.ts`, «free вне
 * охвата задачи»), поэтому дублирования нет, это ровно дополняющий гэп.
 * Переиспользует ту же фикстуру-картинку (см. докстринг в vision.spec.ts).
 */
const VISION_IMAGE_FILE = resolve(
  rootDir,
  "tests/web/vision/assets/qa-vision-red-square.png",
);
const VISION_IMAGE_FILE_NAME = "qa-vision-red-square.png";
const RED_HINTS = ["красн", "red"];

const MB = 1024 * 1024;

/** Собирает ТОЧНО sizeBytes текстовый блоб, который может обработать RAG (ASCII → 1 байт/символ). */
function textOfBytes(sizeBytes: number): Buffer {
  const line = "Maracuya E2E notebook content for RAG indexing test. ";
  return Buffer.from(
    line.repeat(Math.ceil(sizeBytes / line.length)),
    "ascii",
  ).subarray(0, sizeBytes);
}

interface StatusResp {
  files?: { file_id: string; status: string; status_message?: string }[];
}
interface NoteItem {
  id: string;
  name: string;
}
/** GET /notes отдаёт голый массив заметок (терпим и обёртку `{ notes }` — на всякий случай). */
function noteList(
  json: NoteItem[] | { notes?: NoteItem[] } | null,
): NoteItem[] {
  if (Array.isArray(json)) return json;
  return json?.notes ?? [];
}

/** Включает режим генерации изображений через переключатель модели/агента. */
async function enableImageMode(chat: ChatPage): Promise<void> {
  await chat.modelSwitcher.open();
  await chat.modelSwitcher
    .dialog()
    .getByText("Изображение", { exact: true })
    .click();
  await chat.pw.keyboard.press("Escape");
  await expect(chat.modelSwitcher.dialog())
    .toBeHidden({ timeout: 10_000 })
    .catch(() => {});
}

test.describe("tiers · лимиты функций Free", () => {
  test.beforeEach(() => {
    requireTier();
    test.skip(
      projectTier() !== "free",
      "лимиты этого спека специфичны для тарифа Free (см. .meta.ts)",
    );
  });

  // Vision тратит реальное сообщение из дневной квоты Free; держим первым,
  // чтобы ресурсозатратные подтесты файла (vision, генерация изображений)
  // отработали раньше, чем квоту заденет что-то ещё.
  test("зрение: изображение, прикреплённое к чату, видно модели", async ({
    page,
  }) => {
    requireSpendAllowed(); // отправляет реальное сообщение vision-модели
    test.setTimeout(120_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    await chat.attachments.attach(VISION_IMAGE_FILE);
    await chat.attachments.waitUploaded(VISION_IMAGE_FILE_NAME);

    const ask = chat.composer.waitForAskResponse(60_000);
    await chat.composer.send(
      "Какой основной цвет на приложенной картинке? Ответь одним словом на русском.",
    );
    const response = await ask;
    expect(
      response.ok(),
      `POST …/llm/user/chat/ask → ${response.status()}`,
    ).toBeTruthy();
    await expect(chat.composer.sendState()).toBeVisible({ timeout: 60_000 });

    const reply = (await chat.messages.last().innerText()).trim().toLowerCase();
    expect(
      reply.length,
      "ответ ассистента не должен быть пустым",
    ).toBeGreaterThan(0);
    const mentionsRed = RED_HINTS.some((hint) => reply.includes(hint));
    expect(
      mentionsRed,
      `ответ модели должен упоминать красный цвет: «${reply}»`,
    ).toBeTruthy();
  });

  // files-per-message лимит живёт в общем, тир-параметризованном
  // tests/tiers/files-per-message.spec.ts (все тарифы одним спеком).

  test("генерация изображений: разрешена до лимита в 3 за всё время, затем блокируется", async ({
    page,
  }) => {
    requireSpendAllowed(); // генерирует реальные изображения И тратит пожизненную квоту Free
    test.setTimeout(240_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();
    await enableImageMode(chat);

    const limit = chat.upgradeModalByTitle("Лимит изображений достигнут");
    const readyCaption = page.getByText(
      "Изображение доступно в течение 7 дней",
    );
    let successes = 0;
    let limitHit = false;

    for (let attempt = 0; attempt < 4 && !limitHit; attempt++) {
      const before = await readyCaption.count();
      await chat.composer.send(
        `E2E image ${attempt + 1}: небольшой красный круг на белом фоне`,
      );
      await expect(async () => {
        const after = await readyCaption.count();
        const blocked = await limit.isVisible().catch(() => false);
        expect(
          after > before || blocked,
          "изображение готово либо модалка лимита",
        ).toBeTruthy();
      }).toPass({ timeout: 90_000 });

      if (await limit.isVisible().catch(() => false)) {
        limitHit = true;
      } else {
        successes += 1;
      }
    }

    expect(
      successes,
      "Free должен разрешать не более 3 генераций изображений",
    ).toBeLessThanOrEqual(3);
    expect(
      limitHit,
      "модалка лимита изображений должна появиться за 4 попытки",
    ).toBeTruthy();
  });

  test("блокнот: заполняется до 25MB (RAG обрабатывает), отклоняет сверх квоты, затем очищается", async ({
    page,
  }) => {
    requireSpendAllowed(); // реальные загрузки + обработка RAG
    test.setTimeout(360_000);

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const nbName = `e2e-nb-${Date.now()}`;
    let noteId = "";

    const clearNotebooks = async (): Promise<void> => {
      const res = await page.request.get(`${urls.api}/notes`, {
        headers: { Origin: urls.web },
      });
      const items = noteList(
        res.ok()
          ? ((await res.json()) as NoteItem[] | { notes?: NoteItem[] })
          : null,
      );
      for (const n of items) {
        await page.request
          .delete(`${urls.api}/notes/${n.id}`, {
            headers: { Origin: urls.web },
          })
          .catch(() => {});
      }
    };
    const newFolder = async (name: string) => {
      await chat.sidebar.tab("Папки").click();
      await page.getByRole("button", { name: "Новая папка" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Создать новую папку" });
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await dialog.getByPlaceholder("Введите название папки...").fill(name);
      return dialog;
    };
    const files = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        name: `${prefix}-${i + 1}.txt`,
        mimeType: "text/plain",
        buffer: textOfBytes(5 * MB),
      }));

    try {
      // ── Начинаем с чистой квоты: удаляем оставшиеся блокноты ────────────
      await clearNotebooks();
      const storageRes = await page.request.get(`${urls.api}/notes/storage`, {
        headers: { Origin: urls.web },
      });
      const storage = storageRes.ok()
        ? ((await storageRes.json()) as { used?: number })
        : {};
      expect(
        storage.used ?? 0,
        "квота должна освободиться после очистки",
      ).toBeLessThan(5 * MB);

      // ── Папка A: 15MB помещается, сохраняется, RAG обрабатывает каждый файл ──
      const dialogA = await newFolder(nbName);
      await dialogA.locator('input[type="file"]').setInputFiles(files("nb", 3)); // 15MB
      await expect(
        chat.upgradeModalByTitle("Хранилище заполнено"),
        "15MB должно поместиться в квоту 25MB",
      ).toHaveCount(0);
      const saveA = dialogA.getByRole("button", { name: "Сохранить" });
      await expect(
        saveA,
        "«Сохранить» включается по завершении загрузок",
      ).toBeEnabled({
        timeout: 90_000,
      });
      await saveA.click();
      await expect(dialogA).toBeHidden({ timeout: 60_000 });

      const notesRes = await page.request.get(`${urls.api}/notes`, {
        headers: { Origin: urls.web },
      });
      const notes = noteList(
        notesRes.ok()
          ? ((await notesRes.json()) as NoteItem[] | { notes?: NoteItem[] })
          : null,
      );
      noteId = notes.find((n) => n.name === nbName)?.id ?? "";
      expect(
        noteId,
        `созданный блокнот "${nbName}" должен быть в списке`,
      ).toBeTruthy();

      await expect(async () => {
        const st = await page.request.get(
          `${urls.api}/notes/${noteId}/files/status`,
          { headers: { Origin: urls.web } },
        );
        const body = st.ok() ? ((await st.json()) as StatusResp) : {};
        const list = body.files ?? [];
        expect(
          list.length,
          "статус должен перечислять загруженные файлы",
        ).toBeGreaterThanOrEqual(3);
        const failed = list.filter(
          (f) => f.status === "error" || f.status === "failed",
        );
        expect(
          failed,
          `RAG упал на: ${failed.map((f) => f.file_id).join(", ")}`,
        ).toHaveLength(0);
        expect(
          list.every((f) => f.status === "ready" || f.status === "done"),
          "все файлы обработаны RAG",
        ).toBeTruthy();
      }).toPass({ timeout: 240_000, intervals: [3000] });

      // ── Папка B: ещё 15MB превышает квоту 25MB → модалка «Хранилище заполнено» ──
      const dialogB = await newFolder(`${nbName}-over`);
      await dialogB
        .locator('input[type="file"]')
        .setInputFiles(files("over", 3)); // +15MB → >25MB
      await expect(chat.upgradeModalByTitle("Хранилище заполнено")).toBeVisible(
        { timeout: 20_000 },
      );
    } finally {
      // ── Уборка: удаляем каждый блокнот (папка A + любой черновик) ──────
      await clearNotebooks().catch(() => {});
    }
  });
});

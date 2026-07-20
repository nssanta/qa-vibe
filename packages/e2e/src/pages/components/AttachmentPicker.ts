import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Пикер вложений композера чата: скрытый `<input type="file">` (multiple,
 * единственный в разметке `/chat`) плюс плашка выбранного вложения
 * (`SelectedAttachments`), которая рендерится над полем ввода.
 *
 * Инпут всегда смонтирован в DOM — визуально скрыт классом `hidden`, клик по
 * кнопке «+» перед выбором не нужен, `setInputFiles` работает напрямую.
 */
export class AttachmentPicker {
  constructor(private readonly page: Page) {}

  /** Скрытый инпут выбора файла в композере. */
  input(): Locator {
    return this.page.locator('input[type="file"]');
  }

  /** Прикрепляет один или несколько файлов по абсолютным путям. */
  async attach(...filePaths: string[]): Promise<void> {
    await this.input().setInputFiles(filePaths);
  }

  /** Плашка вложения в композере, найденная по (визуально усечённому) имени файла. */
  chip(fileName: string): Locator {
    return this.page.getByText(fileName, { exact: true });
  }

  /**
   * Ждёт завершения клиентской загрузки вложения: плашка с именем файла
   * появилась, а индикатор процента загрузки (`NN%`) исчез.
   *
   * ВАЖНО: бэкенд-индексация файла для RAG (чанкинг/эмбеддинги) дальше в UI
   * никак не индицируется (статус "processing" в `SelectedAttachments.tsx`
   * закомментирован) — её ждать здесь нельзя. Готовность файла к вопросам по
   * содержимому проверяется на уровне ответа модели (см. `askForCodeWord` в
   * `tests/web/auth/rag/support.ts`), не в этом методе.
   */
  async waitUploaded(fileName: string, timeoutMs = 30_000): Promise<void> {
    await expect(this.chip(fileName)).toBeVisible({ timeout: timeoutMs });
    await expect(this.page.getByText(/^\d+%$/)).toHaveCount(0, {
      timeout: timeoutMs,
    });
  }
}

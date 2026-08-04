import { useRef, useState } from "react";
import {
  archiveTestAsset,
  GENERATED_TEST_DATA_KINDS,
  generateTestData,
  listTestAssets,
  uploadTestAsset,
  type GeneratedTestDataKind,
  type TestAsset,
} from "../api/testAssets";
import { useFetch } from "../hooks";
import { pushErrorToast, pushSuccessToast } from "./Toast";

function assetKind(asset: TestAsset): string {
  if (asset.mimeType.startsWith("image/")) return "изображение";
  if (asset.mimeType.includes("pdf")) return "PDF";
  if (asset.mimeType.includes("sheet") || asset.fileName.endsWith(".xlsx"))
    return "таблица";
  if (asset.mimeType.includes("word") || asset.fileName.endsWith(".docx"))
    return "документ";
  return "файл";
}

function formatAssetBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function TestAssetsPicker({
  selectedIds,
  onChange,
}: {
  selectedIds: readonly string[];
  onChange: (ids: string[]) => void;
}): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [kind, setKind] = useState<GeneratedTestDataKind>("text");
  const [fileName, setFileName] = useState("test-data.txt");
  const [content, setContent] = useState("Тестовые данные");
  const [imageWidth, setImageWidth] = useState(640);
  const [imageHeight, setImageHeight] = useState(400);
  const [imageColor, setImageColor] = useState("#4f46e5");
  const assetsQuery = useFetch((signal) => listTestAssets(signal), {
    intervalMs: 30_000,
  });
  const selected = new Set(selectedIds);

  const toggle = (id: string): void => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };

  const upload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadTestAsset(file, temporary);
      onChange([...new Set([...selectedIds, res.asset.id])]);
      await assetsQuery.refresh();
      pushSuccessToast(`Файл «${res.asset.fileName}» готов для теста`);
    } catch (error) {
      pushErrorToast(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const archive = async (asset: TestAsset): Promise<void> => {
    try {
      await archiveTestAsset(asset.id);
      onChange(selectedIds.filter((id) => id !== asset.id));
      await assetsQuery.refresh();
      pushSuccessToast(`«${asset.fileName}» убран из библиотеки`);
    } catch (error) {
      pushErrorToast(error instanceof Error ? error.message : String(error));
    }
  };

  const changeKind = (next: GeneratedTestDataKind): void => {
    const preset = GENERATED_TEST_DATA_KINDS.find(
      (item) => item.value === next,
    )!;
    setKind(next);
    setFileName(preset.defaultFileName);
    setContent(preset.defaultContent);
  };

  const generate = async (): Promise<void> => {
    setGenerating(true);
    try {
      const res = await generateTestData({
        kind,
        fileName,
        content,
        temporary,
        ...(kind === "image"
          ? {
              image: {
                width: imageWidth,
                height: imageHeight,
                color: imageColor,
              },
            }
          : {}),
      });
      onChange([...new Set([...selectedIds, res.asset.id])]);
      await assetsQuery.refresh();
      setCreatorOpen(false);
      pushSuccessToast(
        `Файл «${res.asset.fileName}» создан и выбран для теста`,
      );
    } catch (error) {
      pushErrorToast(error instanceof Error ? error.message : String(error));
    } finally {
      setGenerating(false);
    }
  };

  const assets = assetsQuery.data?.assets ?? [];
  const activeKind = GENERATED_TEST_DATA_KINDS.find(
    (item) => item.value === kind,
  )!;
  return (
    <section className="test-assets-picker" aria-label="Файлы для теста">
      <div className="test-assets-picker__head">
        <div>
          <div className="field-label-row">Файлы для теста</div>
          <p className="hint">
            Загрузи реальный файл или создай тестовые данные. Агент увидит
            только выбранные здесь файлы.
          </p>
        </div>
        <div className="test-assets-picker__actions">
          <button
            type="button"
            className="wizard-btn-ghost"
            onClick={() => setCreatorOpen((open) => !open)}
            disabled={generating}
          >
            {creatorOpen ? "Скрыть создание" : "+ создать файл"}
          </button>
          <button
            type="button"
            className="wizard-btn-ghost"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? "Загружаю…" : "+ загрузить файл"}
          </button>
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        hidden
        onChange={(event) => void upload(event.target.files?.[0])}
      />
      <label className="test-assets-picker__temporary hint">
        <input
          type="checkbox"
          checked={temporary}
          onChange={(event) => setTemporary(event.target.checked)}
        />
        удалить автоматически через 7 дней, если файл не сохранён в сценарии
      </label>
      {creatorOpen && (
        <div
          className="test-assets-picker__creator"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="test-assets-picker__creator-title">
            Создать файл по шаблону
          </div>
          <p className="hint">
            Это быстрые заготовки для частых случаев. Другой поддерживаемый
            формат можно описать агенту — он создаст файл в изолированной
            среде.
          </p>
          <div className="test-assets-picker__creator-grid">
            <label>
              Шаблон файла
              <select
                value={kind}
                onChange={(event) =>
                  changeKind(event.target.value as GeneratedTestDataKind)
                }
              >
                {GENERATED_TEST_DATA_KINDS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Имя файла
              <input
                value={fileName}
                onChange={(event) => setFileName(event.target.value)}
                placeholder={activeKind.defaultFileName}
              />
            </label>
            {kind === "image" ? (
              <div className="test-assets-picker__image-options">
                <label>
                  Ширина
                  <input
                    type="number"
                    min="1"
                    max="2048"
                    value={imageWidth}
                    onChange={(event) =>
                      setImageWidth(Number(event.target.value) || 1)
                    }
                  />
                </label>
                <label>
                  Высота
                  <input
                    type="number"
                    min="1"
                    max="2048"
                    value={imageHeight}
                    onChange={(event) =>
                      setImageHeight(Number(event.target.value) || 1)
                    }
                  />
                </label>
                <label>
                  Заливка
                  <input
                    type="color"
                    value={imageColor}
                    onChange={(event) => setImageColor(event.target.value)}
                  />
                </label>
              </div>
            ) : (
              <label className="test-assets-picker__content">
                Содержимое
                <textarea
                  rows={4}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={activeKind.defaultContent}
                />
              </label>
            )}
          </div>
          <div className="test-assets-picker__creator-actions">
            <button
              type="button"
              onClick={() => void generate()}
              disabled={generating || fileName.trim() === ""}
            >
              {generating ? "Создаю файл…" : "Создать и выбрать"}
            </button>
            <span className="hint">
              Нестандартный файл: опиши агенту формат и данные, либо загрузи
              готовый файл.
            </span>
          </div>
        </div>
      )}
      {assetsQuery.error ? (
        <p className="banner banner--error">
          Не удалось загрузить тестовые данные:{" "}
          {assetsQuery.error instanceof Error
            ? assetsQuery.error.message
            : String(assetsQuery.error)}
        </p>
      ) : assets.length === 0 ? (
        <p className="hint test-assets-picker__empty">
          Пока файлов нет. Загрузи свой или создай текст, таблицу, документ либо
          изображение.
        </p>
      ) : (
        <div className="test-assets-picker__list">
          {assets.map((asset) => (
            <label
              className={`test-assets-picker__row ${selected.has(asset.id) ? "test-assets-picker__row--selected" : ""}`}
              key={asset.id}
            >
              <input
                type="checkbox"
                checked={selected.has(asset.id)}
                onChange={() => toggle(asset.id)}
              />
              <span className="test-assets-picker__name">{asset.fileName}</span>
              <span className="hint">
                {assetKind(asset)} · {formatAssetBytes(asset.bytes)} ·{" "}
                {asset.lifecycle === "temporary" ? "временный" : "сохранён"}
              </span>
              <button
                type="button"
                className="link-button"
                onClick={(event) => {
                  event.preventDefault();
                  void archive(asset);
                }}
              >
                убрать
              </button>
            </label>
          ))}
        </div>
      )}
      {selectedIds.length > 0 && (
        <p className="hint">Выбрано для агента: {selectedIds.length}</p>
      )}
    </section>
  );
}

import { useRef, useState } from "react";
import {
  archiveTestAsset,
  generateRedPngFixture,
  listTestAssets,
  uploadTestAsset,
  type TestAsset,
} from "../api/testAssets";
import { useFetch } from "../hooks";
import { pushErrorToast, pushSuccessToast } from "./Toast";

function assetKind(asset: TestAsset): string {
  if (asset.mimeType.startsWith("image/")) return "изображение";
  if (asset.mimeType.includes("pdf")) return "PDF";
  if (asset.mimeType.includes("sheet") || asset.fileName.endsWith(".xlsx")) return "таблица";
  if (asset.mimeType.includes("word") || asset.fileName.endsWith(".docx")) return "документ";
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

  const generateRedFixture = async (): Promise<void> => {
    setGenerating(true);
    try {
      const res = await generateRedPngFixture();
      onChange([...new Set([...selectedIds, res.asset.id])]);
      await assetsQuery.refresh();
      pushSuccessToast("Красный PNG fixture создан в изолированной песочнице");
    } catch (error) {
      pushErrorToast(error instanceof Error ? error.message : String(error));
    } finally {
      setGenerating(false);
    }
  };

  const assets = assetsQuery.data?.assets ?? [];
  return (
    <section className="test-assets-picker" aria-label="Тестовые данные">
      <div className="test-assets-picker__head">
        <div>
          <div className="field-label-row">Тестовые данные</div>
          <p className="hint">Выбери файлы, доступные агенту и этому тесту. Агент не читает твой диск сам.</p>
        </div>
        <div className="test-assets-picker__actions">
          <button type="button" className="wizard-btn-ghost" onClick={() => void generateRedFixture()} disabled={generating}>
            {generating ? "Создаю…" : "+ красный PNG fixture"}
          </button>
          <button type="button" className="wizard-btn-ghost" onClick={() => inputRef.current?.click()} disabled={uploading}>
            {uploading ? "Загружаю…" : "+ добавить файл"}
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
        <input type="checkbox" checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />
        одноразовый fixture (будет удалён через 7 дней, если тест его не сохранит)
      </label>
      {assetsQuery.error ? (
        <p className="banner banner--error">Не удалось загрузить тестовые данные: {assetsQuery.error instanceof Error ? assetsQuery.error.message : String(assetsQuery.error)}</p>
      ) : assets.length === 0 ? (
        <p className="hint test-assets-picker__empty">Пока файлов нет. Добавь картинку, документ или любой другой fixture.</p>
      ) : (
        <div className="test-assets-picker__list">
          {assets.map((asset) => (
            <label className={`test-assets-picker__row ${selected.has(asset.id) ? "test-assets-picker__row--selected" : ""}`} key={asset.id}>
              <input type="checkbox" checked={selected.has(asset.id)} onChange={() => toggle(asset.id)} />
              <span className="test-assets-picker__name">{asset.fileName}</span>
              <span className="hint">{assetKind(asset)} · {formatAssetBytes(asset.bytes)} · {asset.lifecycle === "temporary" ? "временный" : "библиотека"}</span>
              <button type="button" className="link-button" onClick={(event) => { event.preventDefault(); void archive(asset); }}>
                убрать
              </button>
            </label>
          ))}
        </div>
      )}
      {selectedIds.length > 0 && <p className="hint">Выбрано для агента: {selectedIds.length}</p>}
    </section>
  );
}

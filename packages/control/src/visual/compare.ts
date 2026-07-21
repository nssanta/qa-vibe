import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

/** Результат попиксельного сравнения двух PNG. */
export interface VisualCompareResult {
  /** Число отличающихся пикселей (при разнице размеров — весь кадр). */
  diffPixels: number;
  /** Всего пикселей в кадре сравнения. */
  totalPixels: number;
  /** Доля отличий (0..1). */
  diffRatio: number;
  /** Размеры не совпали — сравнение попиксельно невозможно, считаем 100% диффа. */
  dimsMismatch: boolean;
  baselineDims: { width: number; height: number };
  actualDims: { width: number; height: number };
}

/**
 * Сравнивает два PNG (base64) попиксельно через pixelmatch.
 *
 * При несовпадении размеров pixelmatch неприменим — возвращаем 100% диффа
 * (dimsMismatch), это трактуется вызывающим как провал визуальной проверки.
 *
 * @param baselineB64 Эталон (PNG в base64).
 * @param actualB64   Текущий скриншот (PNG в base64).
 * @returns Метрики сравнения.
 * @throws Если base64 не парсится как PNG (пробрасывает ошибку pngjs).
 */
export function comparePng(
  baselineB64: string,
  actualB64: string,
): VisualCompareResult {
  const a = PNG.sync.read(Buffer.from(baselineB64, "base64"));
  const b = PNG.sync.read(Buffer.from(actualB64, "base64"));
  const baselineDims = { width: a.width, height: a.height };
  const actualDims = { width: b.width, height: b.height };

  if (a.width !== b.width || a.height !== b.height) {
    const total = Math.max(a.width * a.height, b.width * b.height);
    return {
      diffPixels: total,
      totalPixels: total,
      diffRatio: total > 0 ? 1 : 0,
      dimsMismatch: true,
      baselineDims,
      actualDims,
    };
  }

  const total = a.width * a.height;
  const diffPixels = pixelmatch(a.data, b.data, undefined, a.width, a.height, {
    threshold: 0.1,
  });
  return {
    diffPixels,
    totalPixels: total,
    diffRatio: total > 0 ? diffPixels / total : 0,
    dimsMismatch: false,
    baselineDims,
    actualDims,
  };
}

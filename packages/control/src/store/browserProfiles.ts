import type { Store } from "./mongo.js";
import type { BrowserProfileDoc, RunNetworkProfile } from "./types.js";
import { activeProjectListFilter, isDuplicateKeyError } from "./projects.js";

/**
 * Именованные профили браузера (задача #31): builtin-сид, посеваемый идемпотентно
 * при старте control-plane, и резолв профиля по имени в скоупе активного
 * проекта. Слияние профиля с явным `browserState` прогона — см.
 * `runner/browserProfile.ts` (чистые функции, без зависимости от Store).
 */

/** Сид одного builtin-профиля (см. {@link BUILTIN_BROWSER_PROFILES}). */
export interface BuiltinBrowserProfileSeed {
  name: string;
  title: string;
  engine?: "chromium" | "firefox" | "webkit";
  device?: string;
  network?: RunNetworkProfile;
}

/**
 * Builtin-профили браузера, сеемые идемпотентно при старте control-plane (см.
 * {@link ensureBuiltinBrowserProfiles}) — стартовый набор «Профилей браузера»:
 *  - `desktop-chrome` — движок chromium, БЕЗ устройства (== текущий дефолт
 *    e2e, см. `browserMatrixUse` в packages/e2e/playwright.config.ts);
 *  - `iphone-15` / `pixel-7` — мобильная эмуляция; имена устройств —
 *    РЕАЛЬНЫЕ дескрипторы из реестра `devices` пакета `@playwright/test`;
 *  - `slow-3g-desktop` — десктоп с троттлингом сети (пресет `slow-3g`).
 */
export const BUILTIN_BROWSER_PROFILES: readonly BuiltinBrowserProfileSeed[] = [
  { name: "desktop-chrome", title: "Десктоп Chrome", engine: "chromium" },
  { name: "iphone-15", title: "iPhone 15", device: "iPhone 15" },
  { name: "pixel-7", title: "Pixel 7", device: "Pixel 7" },
  {
    name: "slow-3g-desktop",
    title: "Десктоп, медленная 3G",
    network: "slow-3g",
  },
];

/**
 * Гарантирует наличие builtin-профилей (см. {@link BUILTIN_BROWSER_PROFILES}),
 * стампованных `defaultProjectId`. Идемпотентно: уже существующие (по
 * name+projectId) пропускаются без изменений; гонка параллельных первых
 * стартов (два процесса одновременно сеют один и тот же профиль) ловится по
 * duplicate key (уникальный индекс {name,projectId}, см. store/mongo.ts) и
 * молча пропускается — тот же приём, что и {@link ensureDefaultProject}
 * (store/projects.ts) для проектов.
 *
 * @param store Store.
 * @param defaultProjectId Id дефолтного проекта (см. `getDefaultProjectId`).
 */
export async function ensureBuiltinBrowserProfiles(
  store: Store,
  defaultProjectId: string,
): Promise<void> {
  const now = new Date();
  for (const seed of BUILTIN_BROWSER_PROFILES) {
    const existing = await store.browserProfiles.findOne({
      name: seed.name,
      projectId: defaultProjectId,
    });
    if (existing) continue;
    const doc: BrowserProfileDoc = {
      name: seed.name,
      title: seed.title,
      ...(seed.engine ? { engine: seed.engine } : {}),
      ...(seed.device ? { device: seed.device } : {}),
      ...(seed.network !== undefined ? { network: seed.network } : {}),
      projectId: defaultProjectId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await store.browserProfiles.insertOne(doc);
    } catch (err) {
      // Гонка параллельного старта — конкурент уже вставил ТОТ ЖЕ builtin-
      // профиль первым (partial по (name,projectId) unique-индекс); реальные
      // ошибки (НЕ duplicate key) не глотаем.
      if (!isDuplicateKeyError(err)) throw err;
    }
  }
}

/**
 * Резолвит профиль браузера по имени В СКОУПЕ активного проекта — тот же
 * паттерн, что и `scopedGroupFilter` в http/routes/scenarioGroups.ts: доки
 * без `projectId` (сид builtin-профилей до появления проекта либо легаси)
 * видны под ДЕФОЛТНЫМ проектом (см. store/projects.ts).
 *
 * @param store Store.
 * @param name Слаг профиля (`BrowserProfileDoc.name`).
 * @returns Профиль или null, если такого имени нет в активном проекте.
 */
export async function findBrowserProfileByName(
  store: Store,
  name: string,
): Promise<BrowserProfileDoc | null> {
  const scopeFilter = await activeProjectListFilter(store);
  const doc = await store.browserProfiles.findOne({ name, ...scopeFilter });
  return doc as BrowserProfileDoc | null;
}

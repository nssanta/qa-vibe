import type { BrowserProfileDoc, RunBrowserState } from "../store/types.js";

/**
 * Слияние именованного профиля браузера (задача #31) с явным `browserState`
 * прогона/сценария. Чистые функции (без Store) — резолв профиля по имени
 * см. `store/browserProfiles.ts` `findBrowserProfileByName`.
 */

/**
 * Конвертирует профиль браузера в фрагмент {@link RunBrowserState} — переводит
 * структурный `viewport {width,height}` профиля в СТРОКУ `"WIDTHxHEIGHT"`
 * (формат `RunBrowserState.viewport`), остальные поля переносит как есть.
 * Поля, не заданные в профиле, в результат не попадают (та же экономность,
 * что и у {@link browserStateEnv} в runner/leases.ts).
 *
 * @param profile Профиль браузера (BrowserProfileDoc).
 * @returns Фрагмент RunBrowserState без пустых полей.
 */
export function browserProfileToState(
  profile: BrowserProfileDoc,
): RunBrowserState {
  const out: RunBrowserState = {};
  if (profile.engine) out.engine = profile.engine;
  if (profile.channel) out.channel = profile.channel;
  if (profile.device) out.device = profile.device;
  if (profile.viewport) {
    out.viewport = `${profile.viewport.width}x${profile.viewport.height}`;
  }
  if (profile.network !== undefined) out.network = profile.network;
  if (profile.clearCache) out.clearCache = profile.clearCache;
  if (profile.clearCookies) out.clearCookies = profile.clearCookies;
  return out;
}

/**
 * Сливает базовый `browserState` профиля с явным `browserState` прогона/
 * сценария — ПОЛЕ-В-ПОЛЕ, явное значение ПОБЕЖДАЕТ (профиль — только база,
 * см. задачу #31). Ни профиля, ни явного состояния нет ⇒ `undefined`
 * (поведение «нет browserState вовсе» не меняется — прежний дефолт e2e).
 *
 * @param profileState Фрагмент из профиля (см. {@link browserProfileToState})
 *   либо undefined (профиль не резолвился/не задан).
 * @param explicit Явный `browserState` прогона/сценария (или undefined).
 * @returns Слитый RunBrowserState либо undefined, если оба пусты.
 */
export function mergeBrowserState(
  profileState: RunBrowserState | undefined,
  explicit: RunBrowserState | undefined,
): RunBrowserState | undefined {
  if (!profileState && !explicit) return undefined;
  const merged: Record<string, unknown> = { ...profileState };
  for (const [key, value] of Object.entries(explicit ?? {})) {
    if (value !== undefined) merged[key] = value;
  }
  return Object.keys(merged).length > 0
    ? (merged as RunBrowserState)
    : undefined;
}

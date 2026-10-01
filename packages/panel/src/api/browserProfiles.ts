import { apiFetch } from "../api";
import type { NetworkConfig } from "./scenarioGroups";

/**
 * API-модуль именованных профилей браузера («Профили браузера», задача #31) —
 * переиспользуемые пресеты настроек запуска (движок/канал/устройство/viewport/
 * сеть/очистка кук-кэша), на которые прогон может сослаться по имени вместо
 * того, чтобы каждый раз вручную задавать «Состояние браузера» (см.
 * BrowserStateControls). Резолв/слияние с явным browserState прогона —
 * забота бэка (runner/browserProfile.ts: профиль — база, явное значение
 * побеждает поле-в-поле); панель лишь посылает имя профиля (`browserProfile`)
 * в createRun/runGroupFanout (см. ../api.ts, api/scenarioGroups.ts).
 *
 * Контракт бэка — packages/control/src/http/routes/browserProfiles.ts (сверено
 * с реализацией, не угадано): GET/POST /browser-profiles, PUT/DELETE
 * /browser-profiles/:name. Слаг-имя уникально В СКОУПЕ активного проекта (тот
 * же паттерн, что и у ScenarioGroup, см. api/scenarioGroups.ts). Встроенные
 * профили (desktop-chrome/iphone-15/pixel-7/slow-3g-desktop) сидятся под
 * дефолтным проектом и полностью равноправны — редактируются/удаляются как
 * обычные.
 */

/** Движок браузера — см. QA_BROWSER_ENGINE в packages/e2e/playwright.config.ts. */
export type BrowserEngine = "chromium" | "firefox" | "webkit";

/**
 * Размер окна просмотра профиля — СТРУКТУРНЫЙ объект (в отличие от строки
 * `"<ширина>x<высота>"` у RunBrowserState.viewport/RunBrowserStateInput.viewport
 * в ../api.ts) — так хранит бэк (см. BrowserProfileDoc.viewport).
 */
export interface BrowserProfileViewport {
  width: number;
  height: number;
}

/** Именованный профиль браузера (элемент ответа GET /browser-profiles). */
export interface BrowserProfile {
  /** Mongo _id (строкой) — не используется для резолва, только для React key. */
  _id?: string;
  /** Слаг вида [a-z0-9-]+ — стабильный идентификатор профиля, не меняется PUT. */
  name: string;
  /** Человекочитаемое название («iPhone 15», «Медленная 3G»). */
  title: string;
  engine?: BrowserEngine;
  channel?: string;
  device?: string;
  viewport?: BrowserProfileViewport;
  network?: NetworkConfig;
  clearCache?: boolean;
  clearCookies?: boolean;
  /** Проект-владелец (скоуп) — опционально ради обратной совместимости легаси-доков. */
  projectId?: string;
}

/**
 * Редактируемые поля профиля (без `name` — он задаётся один раз при создании
 * и не меняется PUT, см. `updateBrowserProfile`). Все поля опциональны —
 * профиль переопределяет только то, что в нём задано.
 */
export interface BrowserProfileInput {
  title: string;
  engine?: BrowserEngine;
  channel?: string;
  device?: string;
  viewport?: BrowserProfileViewport;
  network?: NetworkConfig;
  clearCache?: boolean;
  clearCookies?: boolean;
}

/** GET /browser-profiles — список профилей (встроенные + свои, в скоупе активного проекта). */
export function getBrowserProfiles(
  signal?: AbortSignal,
): Promise<{ profiles: BrowserProfile[] }> {
  return apiFetch<{ profiles: BrowserProfile[] }>("/browser-profiles", {
    signal,
  });
}

/** POST /browser-profiles — создать профиль (409 при дубле `name` в скоупе активного проекта). */
export function createBrowserProfile(
  body: BrowserProfileInput & { name: string },
): Promise<{ profile: BrowserProfile }> {
  return apiFetch<{ profile: BrowserProfile }>("/browser-profiles", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * PUT /browser-profiles/:name — обновить профиль. ПОЛНАЯ замена редактируемых
 * полей (как PUT /groups/:name у наборов сценариев): поля, отсутствующие в
 * `body`, бэк снимает ($unset) — присылать нужно ровно то, что должно остаться
 * заданным, а не патч поверх старого значения.
 */
export function updateBrowserProfile(
  name: string,
  body: BrowserProfileInput,
): Promise<{ profile: BrowserProfile }> {
  return apiFetch<{ profile: BrowserProfile }>(
    `/browser-profiles/${encodeURIComponent(name)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /browser-profiles/:name — удалить профиль (в т.ч. встроенный — он равноправен с созданными вручную). */
export function deleteBrowserProfile(name: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/browser-profiles/${encodeURIComponent(name)}`,
    {
      method: "DELETE",
    },
  );
}

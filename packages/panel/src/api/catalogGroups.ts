import { apiFetch } from "../api";
import type { CustomScenarioDoc } from "../types";

/**
 * API-модуль пользовательских папок каталога (catalog groups): раскладка
 * сценариев по своим папкам поверх структуры кода.
 *
 * Модель (см. packages/control/src/http/routes/catalogGroups.ts): «папка»
 * кастомного сценария — это его единственный элемент `suites[]`. Группа —
 * запись в `catalog_groups` (свободное имя). Move задаёт сценарию ровно одну
 * группу (заменяет suites целиком); перемещать можно ТОЛЬКО кастомные
 * сценарии (id вида `custom.*`) — встроенные копируются как custom
 * (copyBuiltinScenario), а не переносятся.
 *
 * ВНИМАНИЕ: бэк-эндпоинты /catalog-groups могут отвечать 404/501, пока
 * бэкенд-агент их не примонтировал (или ещё не задеплоено). Вызывающий код
 * трактует 404/501 как «модуль ещё не готов» и деградирует UI, а не падает.
 */

/** Пользовательская папка каталога (ответ GET /catalog-groups). */
export interface CatalogGroup {
  _id?: string;
  name: string;
  note?: string;
  createdAt: string;
}

/** GET /catalog-groups — список пользовательских папок каталога. */
export function listCatalogGroups(
  signal?: AbortSignal,
): Promise<{ groups: CatalogGroup[] }> {
  return apiFetch<{ groups: CatalogGroup[] }>("/catalog-groups", { signal });
}

/** POST /catalog-groups — создать папку. */
export function createCatalogGroup(body: {
  name: string;
  note?: string;
}): Promise<{ group: CatalogGroup }> {
  return apiFetch<{ group: CatalogGroup }>("/catalog-groups", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /catalog-groups/:id — переименовать папку (и/или заметку). */
export function renameCatalogGroup(
  id: string,
  body: { name: string; note?: string },
): Promise<{ group: CatalogGroup }> {
  return apiFetch<{ group: CatalogGroup }>(
    `/catalog-groups/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /catalog-groups/:id — удалить папку. */
export function deleteCatalogGroup(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/catalog-groups/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * POST /catalog-groups/move — переместить КАСТОМНЫЙ сценарий (`custom.*`) в папку.
 *
 * `groupId: null` (или не задан) — вернуть сценарий в дефолтную папку `custom`
 * («без своей папки»). `groupId` — `_id` записи из listCatalogGroups.
 * `groupName` — запасной путь: свободный лейбл без записи в catalog_groups
 * (панель им не пользуется, но бэк его поддерживает).
 *
 * @throws ApiError(400) если scenarioId не кастомный (встроенные сценарии
 *   через move не переносятся — см. copyBuiltinScenario).
 */
export function moveScenario(body: {
  scenarioId: string;
  groupId?: string | null;
  groupName?: string | null;
}): Promise<{ scenario: CustomScenarioDoc }> {
  return apiFetch<{ scenario: CustomScenarioDoc }>("/catalog-groups/move", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * POST /catalog-groups/copy — скопировать кастомный сценарий (новый id,
 * заголовок с суффиксом «(копия)», та же папка/шаги).
 *
 * @throws ApiError(404) если scenarioId не найден среди кастомных.
 */
export function copyCustomScenario(
  scenarioId: string,
): Promise<{ scenario: CustomScenarioDoc }> {
  return apiFetch<{ scenario: CustomScenarioDoc }>("/catalog-groups/copy", {
    method: "POST",
    body: JSON.stringify({ scenarioId }),
  });
}

/**
 * POST /catalog-groups/copy-builtin — скопировать встроенный (кодовый)
 * сценарий «как свой» (custom): попадает в дефолтную папку `custom`, дальше
 * с ним можно работать как с обычным кастомным (в т.ч. перемещать по папкам).
 *
 * @throws ApiError(400) если у встроенного сценария нет исполняемых `steps`
 *   (декларативные code-сценарии без шагов скопировать как custom нельзя).
 * @throws ApiError(404) если scenarioId не найден в catalog.json.
 */
export function copyBuiltinScenario(
  scenarioId: string,
): Promise<{ scenario: CustomScenarioDoc }> {
  return apiFetch<{ scenario: CustomScenarioDoc }>(
    "/catalog-groups/copy-builtin",
    {
      method: "POST",
      body: JSON.stringify({ scenarioId }),
    },
  );
}

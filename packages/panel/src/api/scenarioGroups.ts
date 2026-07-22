import { apiFetch } from "../api";

/**
 * API-модуль именованных наборов сценариев («Мои наборы»): гибкий список id
 * сценариев, который запускается одной кнопкой (аналог suite, но заданный
 * пользователем без правки кода).
 *
 * Модель отличается от «Моих папок» (см. api/catalogGroups.ts, папки для
 * раскладки СВОИХ тестов по каталогу): набор — это плоский список id
 * (`scenarioIds`), который панель шлёт напрямую в `POST /runs` как
 * `scenarios[]` (см. createRun в ../api.ts).
 *
 * ВНИМАНИЕ: бэк-эндпоинты /groups могут отвечать 404/501, пока бэкенд-агент
 * их не примонтировал (или ещё не задеплоено). Вызывающий код трактует
 * 404/501 как «модуль ещё не готов» и деградирует UI, а не падает.
 */

/** Именованный набор сценариев (ответ GET /groups). */
export interface ScenarioGroup {
  _id?: string;
  /** Слаг [a-z0-9-]+ — стабильный идентификатор набора, не меняется PUT. */
  name: string;
  title: string;
  scenarioIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** GET /groups — список именованных наборов сценариев. */
export function listScenarioGroups(
  signal?: AbortSignal,
): Promise<{ groups: ScenarioGroup[] }> {
  return apiFetch<{ groups: ScenarioGroup[] }>("/groups", { signal });
}

/** POST /groups — создать набор. */
export function createScenarioGroup(body: {
  name: string;
  title: string;
  scenarioIds: string[];
}): Promise<{ group: ScenarioGroup }> {
  return apiFetch<{ group: ScenarioGroup }>("/groups", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /groups/:name — обновить название и/или состав набора (name неизменен). */
export function updateScenarioGroup(
  name: string,
  body: { title: string; scenarioIds: string[] },
): Promise<{ group: ScenarioGroup }> {
  return apiFetch<{ group: ScenarioGroup }>(
    `/groups/${encodeURIComponent(name)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /groups/:name — удалить набор. */
export function deleteScenarioGroup(name: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/groups/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });
}

/**
 * Сгенерировать слаг-заготовку из русского/произвольного названия (для
 * автозаполнения поля `name` в модалке сохранения набора). Латиница/цифры
 * из транслитерации по буквам не делаем (не нужно — слаг лишь предзаполняет
 * поле, пользователь может его поправить); кириллица просто отбрасывается,
 * пробелы/спецсимволы — в дефис.
 *
 * @param title Название набора.
 * @returns Слаг вида `[a-z0-9-]+` (может быть пустым, если в названии нет
 *   латиницы/цифр — тогда поле остаётся пустым для ручного ввода).
 */
export function slugifyGroupName(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

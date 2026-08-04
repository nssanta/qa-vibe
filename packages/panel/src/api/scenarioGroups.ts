import { apiFetch, type RunBrowserStateInput } from "../api";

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
 *
 * ── Конфиг по тестам (per-сценарий оверрайды набора) ─────────────────────────
 *
 * Поверх простого «запустить весь набор одним прогоном» есть более гибкий
 * режим: каждому сценарию набора можно точечно переопределить часть конфига
 * запуска (env/аккаунт/роль/сессия/сеть/таймауты) — то, что не переопределено,
 * наследуется из общего конфига запуска. См. PUT /groups/:name/overrides и
 * POST /groups/:name/run (fan-out — по одному прогону на каждый уникальный
 * ЭФФЕКТИВНЫЙ конфиг после слияния).
 */

/** Пресет искусственного ограничения сети (throttling) для оверрайда сценария. */
export type NetworkPreset = "offline" | "slow-3g" | "fast-3g";

/** Точные параметры сети — когда готового пресета недостаточно. */
export interface NetworkCustom {
  downloadKbps: number;
  uploadKbps: number;
  latencyMs: number;
}

/** Ограничение сети в оверрайде: готовый пресет ИЛИ точные параметры. */
export type NetworkConfig = NetworkPreset | NetworkCustom;

/**
 * Таймауты одного сценария, мс. Все поля опциональны — не задано ⇒ дефолт
 * e2e-профиля (наследуется, как и остальные поля оверрайда).
 */
export interface TimeoutsConfig {
  test?: number;
  action?: number;
  navigation?: number;
  expect?: number;
  element?: number;
  chatReply?: number;
  download?: number;
}

/**
 * Оверрайд конфигурации запуска для ОДНОГО сценария набора (ключ — scenarioId,
 * см. PUT /groups/:name/overrides). Любое поле не задано ⇒ наследуется из
 * общего конфига запуска набора (форма запуска / тело POST /groups/:name/run).
 */
export interface OverrideConfig {
  env?: string;
  platforms?: string;
  accountId?: string;
  role?: "user" | "admin";
  sessionName?: string;
  network?: NetworkConfig;
  timeouts?: TimeoutsConfig;
}

/** Именованный набор сценариев (ответ GET /groups). */
export interface ScenarioGroup {
  _id?: string;
  /** Слаг [a-z0-9-]+ — стабильный идентификатор набора, не меняется PUT. */
  name: string;
  title: string;
  scenarioIds: string[];
  /** Per-сценарий оверрайды конфига («Конфиг по тестам») — ключ scenarioId. */
  overrides?: Record<string, OverrideConfig>;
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
 * PUT /groups/:name/overrides — задать/очистить «Конфиг по тестам» набора.
 * Ключи `overrides` обязаны быть id сценариев ИМЕННО этого набора (бэк
 * валидирует и отвергает посторонние id) — пустой объект `{}` очищает ВСЕ
 * оверрайды набора разом.
 *
 * @param name Слаг набора.
 * @param overrides Карта scenarioId → оверрайд (полная замена, не патч).
 */
export function setGroupOverrides(
  name: string,
  overrides: Record<string, OverrideConfig>,
): Promise<{ group: ScenarioGroup }> {
  return apiFetch<{ group: ScenarioGroup }>(
    `/groups/${encodeURIComponent(name)}/overrides`,
    { method: "PUT", body: JSON.stringify({ overrides }) },
  );
}

/**
 * Тело POST /groups/:name/run («гибкий» fan-out запуск набора) — те же поля,
 * что и у createRun (см. ../api.ts), но БЕЗ `suite`/`scenarios` (сценарии уже
 * заданы составом набора) и с обязательным `env` (дефолт для сценариев без
 * собственного оверрайда `env`).
 */
export interface RunGroupFanoutBody {
  env: string;
  /** One explicit confirmation can cover every live target selected by per-test overrides. */
  safetyMode?: "safe" | "confirmed";
  platforms?: string;
  accountId?: string;
  /** Плоская строка, как в createRun — по историческим причинам не сужена до VaultRole. */
  role?: string;
  sessionName?: string;
  browserState?: RunBrowserStateInput;
  /**
   * Имя именованного профиля браузера (задача #31, см. api/browserProfiles.ts
   * BrowserProfile.name) — резолвится ОДИН РАЗ и передаётся в КАЖДЫЙ прогон
   * fan-out'а как база browserState (см. http/routes/scenarioGroups.ts).
   */
  browserProfile?: string;
  live?: boolean;
  actor?: string;
}

/** Эффективный (дефолт тела ⊕ оверрайд сценария) конфиг одного прогона fan-out. */
export interface GroupFanoutRunConfig {
  env: string;
  platforms?: string;
  accountId?: string;
  role?: string;
  sessionName?: string;
  network?: NetworkConfig;
  timeouts?: TimeoutsConfig;
}

/** Один прогон, поставленный fan-out запуском набора (см. POST /groups/:name/run). */
export interface GroupFanoutRun {
  seq: number;
  /** Id сценариев, у которых эффективный конфиг совпал — идут этим прогоном. */
  scenarios: string[];
  config: GroupFanoutRunConfig;
}

/**
 * POST /groups/:name/run — «гибкий» (fan-out) запуск набора: сценарии с
 * ОДИНАКОВЫМ эффективным конфигом (дефолт тела ⊕ per-сценарий оверрайд из
 * setGroupOverrides) идут ОДНИМ прогоном — на выходе от одного до N прогонов
 * (N = число уникальных эффективных конфигов среди сценариев набора).
 *
 * Простой запуск ВСЕГО набора одним прогоном без разбивки по конфигу
 * остаётся доступен как раньше — через `createRun({scenarios: group.scenarioIds, ...})`
 * (см. runGroup в DashboardSection.tsx), этот вызов его не заменяет.
 *
 * @param name Слаг набора.
 * @param body Дефолтный конфиг запуска (см. RunGroupFanoutBody) — env обязателен.
 */
export function runGroupFanout(
  name: string,
  body: RunGroupFanoutBody,
): Promise<{ runs: GroupFanoutRun[] }> {
  return apiFetch<{ runs: GroupFanoutRun[] }>(
    `/groups/${encodeURIComponent(name)}/run`,
    { method: "POST", body: JSON.stringify(body) },
  );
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

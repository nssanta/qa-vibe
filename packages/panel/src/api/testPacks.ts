import { apiFetch, type RunBrowserStateInput } from "../api";
import type { ProjectPackRef } from "./projects";

/** Exact versions advertised by the server's installed registry. */
export interface RegisteredTestPack extends ProjectPackRef {
  title: string;
  runtime?: { sourceDir: string; inventoryPath?: string };
}

export function listTestPacks(signal?: AbortSignal): Promise<{
  packs: RegisteredTestPack[];
  activeRefs: ProjectPackRef[];
  activeProjectId: string | null;
}> {
  return apiFetch("/test-packs", { signal });
}

/** Immutable inventory acceptance-тестов одного подключённого test pack. */
export interface TestPackInventory {
  schemaVersion: 1;
  pack: { id: string; version: string };
  source: { checksum: string };
  totals: { tests: number; files: number; projects: number };
  projects: Array<{ id: string; tests: number; files: number }>;
  /** Точные идентичности, полученные из `playwright test --list` при импорте pack. */
  tests: Array<{
    id: string;
    project: string;
    file: string;
    line: number;
    column: number;
    title: string;
    titlePath: string[];
    tags: string[];
    expectedStatus: string;
  }>;
}

/** Один разрешённый способ выбрать scope immutable pack-а. */
export type TestPackSelection =
  | { kind: "all" }
  /** Обычный scope pack-а: исключает явно описанные known gaps и тяжёлые fixtures. */
  | { kind: "recommended" }
  | { kind: "project"; project: string }
  /** A file belongs to the displayed Playwright-project branch. */
  | { kind: "file"; file: string; project?: string }
  | { kind: "test"; testId: string };

/** Честно отмеченная известная продуктовая причина падения из manifest pack-а. */
export interface TestPackKnownProductGap {
  id: string;
  sourcePath: string;
  reason: string;
}

/** Тяжёлая временная фикстура, которую pack создаёт и удаляет сам. */
export interface TestPackHeavyFixture {
  sourcePath: string;
  bytes: number;
  reason: string;
}

/**
 * Active-project view inventory. Важно: это не глобальный `/test-packs/:id`:
 * сервер сначала убеждается, что конкретная версия действительно подключена
 * к текущему проекту.
 */
export interface ActiveProjectTestPackInventoryResponse {
  kind: "runnable";
  projectId: string;
  ref: { id: string; version: string };
  pack: {
    id: string;
    version: string;
    title: string;
    knownProductGaps?: TestPackKnownProductGap[];
    heavyFixtures?: TestPackHeavyFixture[];
  };
  inventory: TestPackInventory;
}

/**
 * Pack может поставлять только vocabulary/заготовки. Это нормальное состояние
 * для универсального pack-а, а не ошибка загрузки и не попытка что-то запустить.
 */
export interface ActiveProjectTemplateOnlyPackResponse {
  kind: "templates";
  projectId: string;
  ref: { id: string; version: string };
  pack: {
    id: string;
    version: string;
    title: string;
  };
}

export type ActiveProjectTestPackResponse =
  | ActiveProjectTestPackInventoryResponse
  | ActiveProjectTemplateOnlyPackResponse;

/** Ответ строгого запуска pack-а. */
export interface CreateTestPackRunResponse {
  seq: number;
  status: string;
  selection: {
    packId: string;
    packVersion: string;
  } & TestPackSelection;
}

/**
 * GET /test-packs/:id/inventory — сервер проверяет checksum inventory against
 * manifest before answering, therefore panel never renders a stale hand-made
 * counter as if it were executable scope.
 */
export function getTestPackInventory(
  id: string,
  version: string,
  signal?: AbortSignal,
): Promise<TestPackInventory> {
  const params = new URLSearchParams({ version });
  return apiFetch<TestPackInventory>(
    `/test-packs/${encodeURIComponent(id)}/inventory?${params.toString()}`,
    { signal },
  );
}

/**
 * Получить inventory пакета, подключённого к текущему проекту. Этот маршрут
 * используется библиотекой: установленный где-то в системе старый pack не
 * может случайно оказаться тестами другого проекта.
 */
export function getActiveProjectTestPackInventory(
  id: string,
  version?: string,
  signal?: AbortSignal,
): Promise<ActiveProjectTestPackResponse> {
  const params = new URLSearchParams();
  if (version !== undefined && version !== "") params.set("version", version);
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return apiFetch<ActiveProjectTestPackResponse>(
    `/projects/active/test-packs/${encodeURIComponent(id)}/inventory${suffix}`,
    { signal },
  );
}

/**
 * Поставить в очередь ровно один scope из проверенного immutable inventory.
 * Здесь намеренно нет `suite`, `grep` и произвольных аргументов Playwright:
 * такой запуск должен быть воспроизводимым и привязанным к проекту.
 */
export function runActiveProjectTestPack(
  id: string,
  body: {
    version?: string;
    selection: TestPackSelection;
    env: string;
    targetId?: string;
    safetyMode?: "safe" | "confirmed";
    actor?: string;
    live?: boolean;
    accountId?: string;
    role?: string;
    sessionName?: string;
    browserState?: RunBrowserStateInput;
    browserProfile?: string;
  },
): Promise<CreateTestPackRunResponse> {
  return apiFetch<CreateTestPackRunResponse>(
    `/projects/active/test-packs/${encodeURIComponent(id)}/runs`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

import { apiFetch } from "../api";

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

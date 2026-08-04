import type { TestPackInventory } from "@qa/catalog";

/**
 * Explicit, immutable selection from a pack inventory.
 *
 * This deliberately has no `suite`, `grep` or arbitrary Playwright arguments:
 * a request can name only an item which was present in `playwright test --list`
 * when the pack version was imported.
 */
export type PackSelection =
  | { kind: "recommended" }
  | { kind: "all" }
  | { kind: "project"; project: string }
  /** `project` makes a file launch match the project branch shown in the UI.
   * It is optional only for backwards compatibility with runs queued before
   * the project-aware picker existed. */
  | { kind: "file"; file: string; project?: string }
  | { kind: "test"; testId: string };

export interface ImmutablePackRunSelection {
  packId: string;
  packVersion: string;
  selection: PackSelection;
}

export interface PackSelectionStage {
  args: string[];
  workers: number;
}

/** Exact immutable test locations which the product marks as opt-out from a
 * routine signal run.  The server derives this list from the checked-in pack
 * manifest; callers never send it. */
export interface RecommendedSelectionOptions {
  excludeTestIds: readonly string[];
}

/** Resolves the pack manifest's source coordinates to immutable inventory ids.
 * Missing or ambiguous coordinates are a hard error: a routine run must not
 * silently omit the wrong test after an upstream import. */
export function recommendedExcludedTestIds(
  inventory: TestPackInventory,
  coordinates: readonly { sourcePath: string; line: number }[],
): string[] {
  const ids = new Set<string>();
  for (const coordinate of coordinates) {
    const matches = inventory.tests.filter(
      (test) =>
        test.file === coordinate.sourcePath && test.line === coordinate.line,
    );
    if (matches.length !== 1) {
      throw new Error(
        `исключение обычного запуска не найдено однозначно: ${coordinate.sourcePath}:${coordinate.line}`,
      );
    }
    ids.add(matches[0]!.id);
  }
  return [...ids].sort();
}

const AUTH_SERIAL_PROJECT_RE = /^web-(auth|free|air|plus|pro)$/;

function workersForProject(project: string): number {
  return AUTH_SERIAL_PROJECT_RE.test(project) ? 1 : 4;
}

function stageForProject(project: string): PackSelectionStage {
  return {
    args: [`--project=${project}`],
    workers: workersForProject(project),
  };
}

/**
 * Resolves a selection to exact Playwright locations/projects from immutable
 * inventory. No fallback to legacy catalog suite names or grep is possible.
 */
export function packSelectionStages(
  selection: PackSelection,
  inventory: TestPackInventory,
  recommended?: RecommendedSelectionOptions,
): PackSelectionStage[] {
  const knownProjects = new Set(
    inventory.projects.map((project) => project.id),
  );
  switch (selection.kind) {
    case "recommended": {
      if (!recommended) {
        throw new Error("для обычного запуска не заданы исключения pack");
      }
      const excluded = new Set(recommended.excludeTestIds);
      const selected = inventory.tests.filter((test) => !excluded.has(test.id));
      if (selected.length === 0) {
        throw new Error("обычный запуск не содержит тестов после исключений");
      }
      // One stage per Playwright project, but every location is explicit. This
      // avoids a mutable grep/legacy suite and still keeps a routine run at a
      // sensible process count instead of spawning one process per test.
      const byProject = new Map<string, TestPackInventory["tests"]>();
      for (const test of selected) {
        const tests = byProject.get(test.project) ?? [];
        tests.push(test);
        byProject.set(test.project, tests);
      }
      return [...byProject.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([project, tests]) => ({
          args: [
            ...tests.map((test) => `${test.file}:${test.line}:${test.column}`),
            `--project=${project}`,
          ],
          workers: workersForProject(project),
        }));
    }
    case "all": {
      const parallel = inventory.projects
        .map((project) => project.id)
        .filter((project) => !AUTH_SERIAL_PROJECT_RE.test(project));
      const serial = inventory.projects
        .map((project) => project.id)
        .filter((project) => AUTH_SERIAL_PROJECT_RE.test(project));
      return [
        ...(parallel.length > 0
          ? [
              {
                args: parallel.map((project) => `--project=${project}`),
                workers: 4,
              },
            ]
          : []),
        ...(serial.length > 0
          ? [
              {
                args: serial.map((project) => `--project=${project}`),
                workers: 1,
              },
            ]
          : []),
      ];
    }
    case "project":
      if (!knownProjects.has(selection.project)) {
        throw new Error(
          `Playwright-проект «${selection.project}» отсутствует в immutable inventory`,
        );
      }
      return [stageForProject(selection.project)];
    case "file": {
      if (selection.project !== undefined) {
        if (!knownProjects.has(selection.project)) {
          throw new Error(
            `Playwright-проект «${selection.project}» отсутствует в immutable inventory`,
          );
        }
        const existsInProject = inventory.tests.some(
          (test) =>
            test.file === selection.file && test.project === selection.project,
        );
        if (!existsInProject) {
          throw new Error(
            `Файл «${selection.file}» отсутствует в Playwright-проекте «${selection.project}» immutable inventory`,
          );
        }
        return [
          {
            args: [selection.file, `--project=${selection.project}`],
            workers: workersForProject(selection.project),
          },
        ];
      }
      // Legacy queued runs did not persist the project. Keep their historical
      // semantics (launch in every inventory project containing the file), but
      // new panel requests always include `project` above.
      const projects = [
        ...new Set(
          inventory.tests
            .filter((test) => test.file === selection.file)
            .map((test) => test.project),
        ),
      ].sort();
      if (projects.length === 0) {
        throw new Error(
          `Файл «${selection.file}» отсутствует в immutable inventory`,
        );
      }
      return projects.map((project) => ({
        args: [selection.file, `--project=${project}`],
        workers: workersForProject(project),
      }));
    }
    case "test": {
      const test = inventory.tests.find((item) => item.id === selection.testId);
      if (!test) {
        throw new Error("Тест отсутствует в immutable inventory");
      }
      // Playwright accepts file:line:column and therefore resolves this one
      // exact test location without title grep ambiguity.
      return [
        {
          args: [
            `${test.file}:${test.line}:${test.column}`,
            `--project=${test.project}`,
          ],
          workers: workersForProject(test.project),
        },
      ];
    }
  }
}

/** Strictly parses the public API shape, rejecting arbitrary runner args. */
export function parsePackSelection(value: unknown): PackSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "recommended") return { kind: "recommended" };
  if (record.kind === "all") return { kind: "all" };
  if (
    record.kind === "project" &&
    typeof record.project === "string" &&
    record.project.trim()
  ) {
    return { kind: "project", project: record.project.trim() };
  }
  if (
    record.kind === "file" &&
    typeof record.file === "string" &&
    record.file.trim()
  ) {
    const project =
      typeof record.project === "string" && record.project.trim()
        ? record.project.trim()
        : undefined;
    return {
      kind: "file",
      file: record.file.trim(),
      ...(project !== undefined ? { project } : {}),
    };
  }
  if (
    record.kind === "test" &&
    typeof record.testId === "string" &&
    record.testId.trim()
  ) {
    return { kind: "test", testId: record.testId.trim() };
  }
  return null;
}

/** Parses the persisted immutable pack reference plus its exact selection. */
export function parseImmutablePackRunSelection(
  value: unknown,
): ImmutablePackRunSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.packId !== "string" ||
    record.packId.trim() === "" ||
    typeof record.packVersion !== "string" ||
    record.packVersion.trim() === ""
  ) {
    return null;
  }
  const selection = parsePackSelection(record.selection);
  return selection
    ? {
        packId: record.packId.trim(),
        packVersion: record.packVersion.trim(),
        selection,
      }
    : null;
}

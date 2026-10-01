import { isAbsolute, resolve, sep } from "node:path";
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
  /** Planning arguments only. File selectors are source-relative expressions;
   * compile them against the materialized runtime before invoking Playwright. */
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

/** Playwright treats location arguments as regular expressions, with an
 * implicit case-insensitive flag unless the /expression/ form is used. */
function escapeLocationPath(path: string): string {
  return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(":", "\\x3a");
}

/** Escaped source-relative planning selector; compile before execution. */
export function packSelectionLocation(
  file: string,
  line?: number,
  column?: number,
): string {
  if (
    !file ||
    file.includes("\\") ||
    file.startsWith("/") ||
    /^[A-Za-z]:/.test(file) ||
    /[\u0000-\u001f\u007f]/.test(file) ||
    file.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("test location must be a safe source-relative POSIX path");
  }
  if (
    (line !== undefined && (!Number.isSafeInteger(line) || line < 0)) ||
    (column !== undefined && (!Number.isSafeInteger(column) || column < 0)) ||
    (line === undefined) !== (column === undefined)
  ) {
    throw new Error(
      "test location must have valid line and column coordinates",
    );
  }
  return (
    `/^${escapeLocationPath(file)}$/` +
    (line === undefined ? "" : `:${line}:${column}`)
  );
}

/** Finishes immutable selection only after the source runtime is materialized.
 * Both ends of each literal absolute filename are anchored: neither a regex
 * lookalike nor another directory ending in the same path can be selected.
 * The explicit /expression/ form also prevents case-insensitive matching.
 * Uncompiled source-relative expressions intentionally match no absolute file.
 */
export function compilePackSelectionArgs(
  args: readonly string[],
  sourceRoot: string,
): string[] {
  if (!isAbsolute(sourceRoot) || /[\u0000-\u001f\u007f]/.test(sourceRoot)) {
    throw new Error("pack source runtime must be an absolute directory");
  }
  const root = resolve(sourceRoot).split(sep).join("/");
  const prefix = escapeLocationPath(root.endsWith("/") ? root : `${root}/`);
  return args.map((arg) => {
    if (arg.startsWith("--project=") && arg.length > "--project=".length) {
      return arg;
    }
    const location = /^\/\^(.+)\$\/((?::\d+:\d+)?)$/.exec(arg);
    if (
      !location ||
      location[1]!.startsWith("/") ||
      /^[A-Za-z]\\x3a\//.test(location[1]!)
    ) {
      throw new Error(
        "pack stage contains an uncompiled or invalid test selector",
      );
    }
    return `/^${prefix}${location[1]}$/${location[2]}`;
  });
}

function workersForProject(_project: string): number {
  // A pack may share a captured account across tests; do not infer isolation
  // from application-specific project naming conventions.
  return 1;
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
  // Playwright's --project matching is case-insensitive, and '*' expands to a
  // wildcard. Reject scopes it cannot represent exactly rather than running
  // another inventory branch under an immutable selection.
  const foldedProjects = new Set<string>();
  for (const project of inventory.projects) {
    const folded = project.id.toLocaleLowerCase();
    if (!project.id || project.id.includes("*") || foldedProjects.has(folded)) {
      throw new Error(
        "immutable inventory contains ambiguous Playwright project names",
      );
    }
    foldedProjects.add(folded);
  }
  if (knownProjects.size === 0) {
    throw new Error("immutable inventory contains no Playwright projects");
  }
  if (inventory.tests.some((test) => !knownProjects.has(test.project))) {
    throw new Error(
      "immutable inventory test references an unknown Playwright project",
    );
  }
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
            ...tests.map((test) =>
              packSelectionLocation(test.file, test.line, test.column),
            ),
            `--project=${project}`,
          ],
          workers: workersForProject(project),
        }));
    }
    case "all": {
      return [
        {
          args: inventory.projects.map((project) => `--project=${project.id}`),
          workers: 1,
        },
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
            args: [
              packSelectionLocation(selection.file),
              `--project=${selection.project}`,
            ],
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
        args: [packSelectionLocation(selection.file), `--project=${project}`],
        workers: workersForProject(project),
      }));
    }
    case "test": {
      const test = inventory.tests.find((item) => item.id === selection.testId);
      if (!test) {
        throw new Error("Тест отсутствует в immutable inventory");
      }
      // Keep both line and column so tests declared on the same source line
      // remain distinct. Compilation supplies the exact absolute filename.
      return [
        {
          args: [
            packSelectionLocation(test.file, test.line, test.column),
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

import type { TestPackInventory } from "@qa/catalog";

/**
 * Explicit, immutable selection from a pack inventory.
 *
 * This deliberately has no `suite`, `grep` or arbitrary Playwright arguments:
 * a request can name only an item which was present in `playwright test --list`
 * when the pack version was imported.
 */
export type PackSelection =
  | { kind: "all" }
  | { kind: "project"; project: string }
  | { kind: "file"; file: string }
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
): PackSelectionStage[] {
  const knownProjects = new Set(
    inventory.projects.map((project) => project.id),
  );
  switch (selection.kind) {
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
    return { kind: "file", file: record.file.trim() };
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

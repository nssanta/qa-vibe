/** Real Playwright collection regressions; no browser, server, or network. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { TestPackInventory } from "@qa/catalog";
import {
  compilePackSelectionArgs,
  packSelectionLocation,
  packSelectionStages,
  type PackSelectionStage,
} from "../runner/packSelection.js";
import { collapseToLiveStage } from "../runner/runner.js";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("playwright/package.json")), "cli.js");
const nodeModules = resolve(
  dirname(require.resolve("playwright/package.json")),
  "..",
);

type CollectedTest = Pick<
  TestPackInventory["tests"][number],
  "project" | "file" | "line" | "column"
>;
interface ListSuite {
  suites?: ListSuite[];
  specs?: Array<{
    file: string;
    line: number;
    column: number;
    tests: Array<{ projectName: string }>;
  }>;
}

async function list(
  root: string,
  args: readonly string[],
): Promise<CollectedTest[]> {
  const { stdout } = await exec(
    process.execPath,
    [cli, "test", "--list", "--reporter=json", "--pass-with-no-tests", ...args],
    {
      cwd: root,
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
      // Do not load the parent test runner or inherit reporter/target settings.
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1" },
    },
  );
  const report = JSON.parse(stdout) as ListSuite & { errors: unknown[] };
  assert.deepEqual(report.errors, []);
  const tests: CollectedTest[] = [];
  const visit = (suite: ListSuite) => {
    for (const spec of suite.specs ?? []) {
      for (const instance of spec.tests) {
        tests.push({
          project: instance.projectName,
          file: spec.file,
          line: spec.line,
          column: spec.column,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  visit(report);
  return tests;
}

function inventoryFor(tests: CollectedTest[]): TestPackInventory {
  const projects = [...new Set(tests.map((item) => item.project))];
  return {
    schemaVersion: 1,
    pack: { id: "literal-locations", version: "v1" },
    source: { checksum: "a".repeat(64) },
    totals: {
      tests: tests.length,
      files: new Set(tests.map((item) => item.file)).size,
      projects: projects.length,
    },
    projects: projects.map((id) => {
      const selected = tests.filter((item) => item.project === id);
      return {
        id,
        tests: selected.length,
        files: new Set(selected.map((item) => item.file)).size,
      };
    }),
    tests: tests.map((item, index) => ({
      ...item,
      id: `test-${index}`,
      title: `Collected test ${index}`,
      titlePath: [`Collected test ${index}`],
      tags: [],
      expectedStatus: "passed",
    })),
  };
}

function identities(tests: CollectedTest[]): string[] {
  return tests
    .map(({ project, file, line, column }) =>
      JSON.stringify([project, file, line, column]),
    )
    .sort();
}

test(
  "immutable pack selectors collect only literal runtime-root files, locations, and projects",
  { timeout: 90_000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "qa-pack-selectors-"));
    const root = join(temp, "source [v1]+(qa)");
    await mkdir(root);
    t.after(() => rm(temp, { recursive: true, force: true }));
    await symlink(nodeModules, join(root, "node_modules"), "dir");
    await writeFile(
      join(root, "playwright.config.cjs"),
      `module.exports = {
    testDir: '.', testMatch: '**/*.spec.ts*',
    projects: [{ name: 'alpha' }, { name: 'beta' }]
  };\n`,
    );
    const file = "e2e/tests/a.b.spec.ts";
    const files = [
      file,
      "e2e/tests/axb.spec.ts",
      "nested/e2e/tests/a.b.spec.ts",
      "e2e/tests/a.b.spec.ts.extra.spec.ts",
      "e2e/tests/A.b.spec.ts",
      "e2e/safe:[v1]+(x)/a[1]+(b).spec.ts",
    ];
    for (const relative of files) {
      await mkdir(dirname(join(root, relative)), { recursive: true });
      // Two declarations share a line: selecting one must preserve its column.
      await writeFile(
        join(root, relative),
        "import { test } from '@playwright/test';\n" +
          "test('first', async () => {}); test('second', async () => {});\n" +
          "test('third', async () => {});\n",
      );
    }
    const inventory = inventoryFor(await list(root, []));
    assert.equal(inventory.tests.length, files.length * 3 * 2);
    const fileTests = inventory.tests.filter(
      (item) => item.file === file && item.project === "alpha",
    );
    assert.equal(fileTests.length, 3);
    const sameLine = fileTests.filter((item) => item.line === 2);
    assert.equal(sameLine.length, 2);
    assert.notEqual(sameLine[0]!.column, sameLine[1]!.column);

    async function assertStages(
      stages: PackSelectionStage[],
      expected: CollectedTest[],
    ) {
      const actual: CollectedTest[] = [];
      for (const stage of stages) {
        actual.push(
          ...(await list(root, compilePackSelectionArgs(stage.args, root))),
        );
      }
      assert.deepEqual(identities(actual), identities(expected));
    }

    await t.test(
      "the fixture exposes Playwright's bare-pattern broadening",
      async () => {
        const broad = await list(root, [file, "--project=alpha"]);
        assert.equal(broad.length, 15);
        assert.equal(new Set(broad.map((item) => item.file)).size, 5);
      },
    );
    await t.test(
      "scoped file excludes regex, prefix, suffix, case, and other-project collisions",
      async () => {
        await assertStages(
          packSelectionStages(
            { kind: "file", file, project: "alpha" },
            inventory,
          ),
          fileTests,
        );
      },
    );
    await t.test(
      "legacy unscoped file selects only that file in its inventory projects",
      async () => {
        await assertStages(
          packSelectionStages({ kind: "file", file }, inventory),
          inventory.tests.filter((item) => item.file === file),
        );
      },
    );
    await t.test("test selection retains both line and column", async () => {
      const selected = sameLine[1]!;
      await assertStages(
        packSelectionStages({ kind: "test", testId: selected.id }, inventory),
        [selected],
      );
    });
    await t.test(
      "recommended exclusions cannot reenter via overlapping filenames or same-line tests",
      async () => {
        const selected = [
          sameLine[1]!,
          fileTests.find((item) => item.line === 3)!,
        ];
        const included = new Set(selected.map((item) => item.id));
        await assertStages(
          packSelectionStages({ kind: "recommended" }, inventory, {
            excludeTestIds: inventory.tests
              .filter((item) => !included.has(item.id))
              .map((item) => item.id),
          }),
          selected,
        );
      },
    );
    await t.test(
      "literal metacharacters and embedded colons work outside the tests directory",
      async () => {
        const specialFile = files.at(-1)!;
        await assertStages(
          packSelectionStages(
            { kind: "file", file: specialFile, project: "alpha" },
            inventory,
          ),
          inventory.tests.filter(
            (item) => item.file === specialFile && item.project === "alpha",
          ),
        );
      },
    );
    await t.test(
      "live collapse preserves exact files, columns, and project restrictions",
      async () => {
        const selected = [
          sameLine[1]!,
          inventory.tests.find(
            (item) => item.file === files.at(-1) && item.project === "alpha",
          )!,
        ];
        const stages = selected.flatMap((item) =>
          packSelectionStages({ kind: "test", testId: item.id }, inventory).map(
            (stage) => ({
              ...stage,
              runtime: "source" as const,
              source: { id: "literal-locations", version: "v1" },
            }),
          ),
        );
        await assertStages([collapseToLiveStage(stages)], selected);
      },
    );
    await t.test(
      "project and all selections preserve the declared inventory project scope",
      async () => {
        await assertStages(
          packSelectionStages({ kind: "project", project: "alpha" }, inventory),
          inventory.tests.filter((item) => item.project === "alpha"),
        );
        await assertStages(
          packSelectionStages({ kind: "all" }, inventory),
          inventory.tests,
        );
      },
    );
    await t.test(
      "planning expressions cannot accidentally match before runtime compilation",
      async () => {
        const [stage] = packSelectionStages(
          { kind: "file", file, project: "alpha" },
          inventory,
        );
        assert.deepEqual(await list(root, stage!.args), []);
      },
    );
  },
);

test("runtime selector compilation rejects unsafe paths, raw arguments, and repeated compilation", () => {
  const inventory = inventoryFor([
    { project: "alpha", file: "e2e/a.b.spec.ts", line: 2, column: 5 },
  ]);
  const [stage] = packSelectionStages(
    { kind: "test", testId: "test-0" },
    inventory,
  );
  assert.deepEqual(stage!.args, [
    "/^e2e/a\\.b\\.spec\\.ts$/:2:5",
    "--project=alpha",
  ]);
  assert.throws(
    () => packSelectionLocation("e2e/a.spec.ts", -1, 1),
    /valid line and column/,
  );
  assert.throws(
    () => packSelectionLocation("e2e/a.spec.ts", 2),
    /valid line and column/,
  );
  assert.throws(
    () => packSelectionLocation("e2e/a.spec.ts", 2, 1.5),
    /valid line and column/,
  );
  const root = resolve(tmpdir(), "runtime [v1]+(qa)");
  const compiled = compilePackSelectionArgs(stage!.args, root);
  assert.equal(compiled[1], "--project=alpha");
  assert.match(compiled[0]!, /\$\/:2:5$/);
  assert.throws(
    () => compilePackSelectionArgs(compiled, root),
    /invalid test selector/,
  );
  for (const args of [
    ["e2e/a.b.spec.ts:2:5"],
    ["--grep=anything"],
    ["--project="],
  ]) {
    assert.throws(
      () => compilePackSelectionArgs(args, root),
      /invalid test selector/,
    );
  }
  assert.throws(
    () => compilePackSelectionArgs(stage!.args, "relative/root"),
    /absolute directory/,
  );
  for (const file of [
    "../escape.spec.ts",
    "/tmp/absolute.spec.ts",
    "e2e/../escape.spec.ts",
    "e2e//a.spec.ts",
    "e2e\\a.spec.ts",
    "C:/a.spec.ts",
    "e2e/a\nspec.ts",
  ]) {
    const invalid = inventoryFor([
      { project: "alpha", file, line: 2, column: 5 },
    ]);
    assert.throws(
      () =>
        packSelectionStages({ kind: "file", file, project: "alpha" }, invalid),
      /safe source-relative/,
    );
  }
});

test("immutable project selectors fail closed when Playwright would broaden their scope", () => {
  const inventory = inventoryFor([
    { project: "alpha", file: "e2e/a.spec.ts", line: 2, column: 1 },
  ]);
  for (const projects of [
    [{ id: "a*", tests: 1, files: 1 }],
    [...inventory.projects, { id: "Alpha", tests: 1, files: 1 }],
    [...inventory.projects, ...inventory.projects],
  ]) {
    assert.throws(
      () => packSelectionStages({ kind: "all" }, { ...inventory, projects }),
      /ambiguous Playwright project/,
    );
  }
  assert.throws(
    () => packSelectionStages({ kind: "all" }, { ...inventory, projects: [] }),
    /no Playwright projects/,
  );
  assert.throws(
    () =>
      packSelectionStages(
        { kind: "test", testId: "test-0" },
        { ...inventory, tests: [{ ...inventory.tests[0]!, project: "other" }] },
      ),
    /unknown Playwright project/,
  );
});

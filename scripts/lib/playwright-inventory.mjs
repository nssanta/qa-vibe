import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

import { scanText } from "./publication-guard.mjs";

const require = createRequire(import.meta.url);

/** Explicit, portable source-only payload selection from a pack manifest. */
export function validateSourceIncludes(included) {
  if (!Array.isArray(included) || included.length === 0) {
    throw new Error("source.included must be a non-empty explicit list");
  }
  for (const entry of included) {
    if (
      typeof entry !== "string" ||
      !entry ||
      entry.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(entry) ||
      entry.startsWith("/") ||
      /^[A-Za-z]:/.test(entry)
    ) {
      throw new Error("source.included entries must be relative POSIX paths");
    }
    const base = entry.endsWith("/**") ? entry.slice(0, -3) : entry;
    const parts = base.split("/");
    if (
      parts.some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.includes("*") ||
          part.startsWith(".env") ||
          /^env(?:$|\.(?:local|prod|production|dev|development|test|staging|secret|secrets)(?:\.|$))/.test(
            part,
          ) ||
          [
            ".auth",
            ".git",
            "node_modules",
            "playwright-report",
            "test-results",
            "reports",
            "artifacts",
          ].includes(part),
      )
    ) {
      throw new Error(`unsafe source.included entry: ${entry}`);
    }
  }
  return included;
}

async function assertRegularPath(root, relative, directory = false) {
  const parts = relative.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const info = await lstat(path.join(root, ...parts.slice(0, index + 1)));
    const expectDirectory = directory || index < parts.length - 1;
    if (
      info.isSymbolicLink() ||
      (expectDirectory ? !info.isDirectory() : !info.isFile())
    ) {
      throw new Error(
        `source-only payload contains a non-regular entry: ${relative}`,
      );
    }
  }
}

function posixPath(value) {
  return value.split(path.sep).join("/");
}

async function walkFiles(root, dir = root) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(root, full)));
    else if (entry.isFile()) files.push(posixPath(path.relative(root, full)));
    else {
      throw new Error(
        `source-only payload contains a non-regular entry: ${posixPath(path.relative(root, full))}`,
      );
    }
  }
  return files;
}

/** Deterministic list of files that belong to the source-only pack payload. */
export async function sourcePayloadFiles(sourceDir, included) {
  validateSourceIncludes(included);
  const rootInfo = await lstat(sourceDir);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error("source-only root must be a regular directory");
  }
  const files = [];
  for (const entry of included) {
    if (entry.endsWith("/**")) {
      const dir = entry.slice(0, -3);
      await assertRegularPath(sourceDir, dir, true);
      files.push(...(await walkFiles(sourceDir, path.join(sourceDir, dir))));
    } else {
      await assertRegularPath(sourceDir, entry);
      files.push(entry);
    }
  }
  // A recursive include cannot smuggle runtime output or credentials into a pack.
  validateSourceIncludes(files);
  return [...new Set(files)].sort();
}

/** Reject files/symlinks outside the explicit source-only allowlist. */
export async function assertSourcePayloadShape(sourceDir, included) {
  const expected = await sourcePayloadFiles(sourceDir, included);
  const actual = (await walkFiles(sourceDir)).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    const expectedSet = new Set(expected);
    const actualSet = new Set(actual);
    const extra = actual.filter((file) => !expectedSet.has(file));
    const missing = expected.filter((file) => !actualSet.has(file));
    throw new Error(
      `source-only payload shape differs; extra=[${extra.join(",")}], missing=[${missing.join(",")}]`,
    );
  }
  return expected;
}

/** Fail closed before a source snapshot can import credentials/private paths. */
export async function assertNoSensitivePayload(sourceDir, included) {
  for (const file of await sourcePayloadFiles(sourceDir, included)) {
    const content = await readFile(path.join(sourceDir, file), "utf8");
    const findings = scanText(file, content);
    if (findings.length) {
      const finding = findings[0];
      throw new Error(
        `sensitive source payload: ${finding.rule} ${file}:${finding.line}`,
      );
    }
  }
}

/**
 * Source-only checksum independent of the checkout/target directory.
 *
 * Each line is `<file sha256>  <relative POSIX path>\n`; the final digest is
 * SHA-256 of the sorted lines.
 */
export async function sourcePayloadChecksum(sourceDir, included) {
  const files = await sourcePayloadFiles(sourceDir, included);
  const lines = [];
  for (const file of files) {
    const digest = createHash("sha256")
      .update(await readFile(path.join(sourceDir, file)))
      .digest("hex");
    lines.push(`${digest}  ${file}\n`);
  }
  return {
    files,
    checksum: createHash("sha256").update(lines.join("")).digest("hex"),
  };
}

/** Resolve Playwright from the platform install, never from imported secrets. */
export function resolvePlaywrightCli(repoRoot) {
  return require.resolve("@playwright/test/cli", { paths: [repoRoot] });
}

export function collectJson(child) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    // Decode across Buffer boundaries: a chunk can end inside a UTF-8 title.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `playwright --list failed (${code ?? "unknown"}): ${stderr || stdout}`,
          ),
        );
        return;
      }
      const start = stdout.indexOf("{");
      if (start < 0) {
        reject(new Error("playwright --list produced no JSON"));
        return;
      }
      try {
        resolve(JSON.parse(stdout.slice(start)));
      } catch (error) {
        reject(
          new Error(`invalid playwright JSON: ${String(error)}\n${stdout}`),
        );
      }
    });
  });
}

function insideDirectory(directory, file) {
  const relative = path.relative(directory, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** JSON reporter files are relative to config.rootDir, not always to tests/. */
function inventoryFile(specFile, project, locations) {
  if (
    typeof specFile !== "string" ||
    !specFile ||
    specFile.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(specFile)
  )
    throw new Error("inventory contains an invalid source file");
  const absolute = path.resolve(locations.rootDir, specFile);
  const testDir = locations.projectTestDirs.get(project);
  if (
    !testDir ||
    !insideDirectory(locations.sourceDir, absolute) ||
    !insideDirectory(testDir, absolute)
  ) {
    throw new Error(
      "inventory source file is outside its pack/project test directory",
    );
  }
  return posixPath(path.relative(locations.sourceDir, absolute));
}

/**
 * Stable, readable ID. Line numbers are deliberately excluded: moving a test
 * inside the same file must not change its identity.
 */
export function stableTestId(project, file, titlePath) {
  const projectPart = encodeURIComponent(project);
  const filePart = file.split("/").map(encodeURIComponent).join("/");
  const titlePart = titlePath.map(encodeURIComponent).join("/");
  return `${projectPart}/${filePart}#${titlePart}`;
}

function walkSuite(suite, parents, file, out, locations) {
  const ownTitle =
    suite.title && suite.title !== suite.file ? String(suite.title) : "";
  const titleParents = ownTitle ? [...parents, ownTitle] : parents;
  for (const spec of suite.specs ?? []) {
    const titlePath = [...titleParents, String(spec.title)].filter(Boolean);
    for (const test of spec.tests ?? []) {
      const project = String(test.projectName || test.projectId || "");
      const normalizedFile = inventoryFile(
        spec.file || file || "",
        project,
        locations,
      );
      out.push({
        id: stableTestId(project, normalizedFile, titlePath),
        project,
        file: normalizedFile,
        line: Number(spec.line ?? 0),
        column: Number(spec.column ?? 0),
        title: String(spec.title ?? ""),
        titlePath,
        tags: Array.isArray(spec.tags) ? spec.tags.map(String).sort() : [],
        expectedStatus: String(test.expectedStatus ?? "passed"),
      });
    }
  }
  for (const child of suite.suites ?? []) {
    walkSuite(child, titleParents, suite.file || file, out, locations);
  }
}

/**
 * Enumerate exactly the requested Playwright projects and build an immutable
 * inventory. No setup/non-acceptance project is included implicitly.
 */
export async function buildPlaywrightInventory({
  repoRoot,
  sourceDir,
  packId,
  version,
  projects,
  sourceChecksum,
}) {
  if (
    !Array.isArray(projects) ||
    projects.length === 0 ||
    projects.some(
      (project) => typeof project !== "string" || !project.trim(),
    ) ||
    new Set(projects).size !== projects.length
  ) {
    throw new Error("inventory requires a non-empty, unique project selection");
  }
  const cli = resolvePlaywrightCli(repoRoot);
  const child = spawn(
    process.execPath,
    [
      cli,
      "test",
      "--list",
      "--reporter=json",
      "--config=playwright.config.ts",
      ...projects.flatMap((project) => ["--project", project]),
    ],
    {
      cwd: sourceDir,
      env: {
        ...process.env,
        QA_ENV: "dev",
        QA_LIST_ONLY: "1",
        QA_RUNNER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const report = await collectJson(child);
  const rootDir = report.config?.rootDir;
  if (typeof rootDir !== "string" || !path.isAbsolute(rootDir))
    throw new Error("Playwright report requires an absolute config.rootDir");
  const absoluteSource = path.resolve(sourceDir);
  if (rootDir !== absoluteSource && !insideDirectory(absoluteSource, rootDir))
    throw new Error("Playwright rootDir is outside the source pack");
  const projectTestDirs = new Map();
  for (const project of projects) {
    const configs = (report.config?.projects ?? []).filter(
      (config) => config.name === project || config.id === project,
    );
    if (
      configs.length !== 1 ||
      typeof configs[0].testDir !== "string" ||
      !path.isAbsolute(configs[0].testDir)
    )
      throw new Error(
        "Playwright report requires one testDir for each selected project",
      );
    const testDir = configs[0].testDir;
    if (testDir !== absoluteSource && !insideDirectory(absoluteSource, testDir))
      throw new Error("Playwright project testDir is outside the source pack");
    projectTestDirs.set(project, testDir);
  }
  const locations = { sourceDir: absoluteSource, rootDir, projectTestDirs };
  const tests = [];
  for (const suite of report.suites ?? []) {
    walkSuite(suite, [], suite.file || "", tests, locations);
  }
  // Verify real paths too: collection cannot certify missing files or symlinks.
  for (const file of new Set(tests.map((test) => test.file))) {
    await assertRegularPath(absoluteSource, file);
  }
  const projectOrder = new Map(
    projects.map((project, index) => [project, index]),
  );
  tests.sort(
    (a, b) =>
      (projectOrder.get(a.project) ?? Number.MAX_SAFE_INTEGER) -
        (projectOrder.get(b.project) ?? Number.MAX_SAFE_INTEGER) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.titlePath.join("\u0000").localeCompare(b.titlePath.join("\u0000")),
  );

  if (tests.some((test) => !projects.includes(test.project))) {
    throw new Error("inventory contains an unrequested project");
  }
  const ids = new Set();
  for (const item of tests) {
    if (ids.has(item.id)) {
      throw new Error(
        `duplicate stable test id (project/file/titlePath): ${item.id}`,
      );
    }
    ids.add(item.id);
  }

  const projectSummaries = projects.map((project) => {
    const matching = tests.filter((test) => test.project === project);
    return {
      id: project,
      tests: matching.length,
      files: new Set(matching.map((test) => test.file)).size,
    };
  });

  return {
    schemaVersion: 1,
    pack: { id: packId, version },
    source: { checksum: sourceChecksum },
    totals: {
      tests: tests.length,
      files: new Set(tests.map((test) => test.file)).size,
      projects: projects.length,
    },
    projects: projectSummaries,
    tests,
  };
}

export function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

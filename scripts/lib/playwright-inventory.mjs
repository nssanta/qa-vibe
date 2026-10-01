import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Files copied from the upstream E2E repository into an immutable test pack. */
export const MARACUYA_SOURCE_FILES = [
  "package.json",
  "playwright.config.ts",
  "suite-manifest.json",
  "tsconfig.json",
  "scripts/check-suite.mjs",
  "scripts/collect.mjs",
  "scripts/list-tests.mjs",
  "scripts/qa-reporter.mjs",
  "scripts/suite-meta.mjs",
];

/** Source-only directory trees copied recursively into an immutable test pack. */
export const MARACUYA_SOURCE_DIRS = ["src", "tests"];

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
export async function sourcePayloadFiles(sourceDir) {
  const files = [...MARACUYA_SOURCE_FILES];
  for (const dir of MARACUYA_SOURCE_DIRS) {
    const full = path.join(sourceDir, dir);
    for (const file of await walkFiles(sourceDir, full)) files.push(file);
  }
  return [...new Set(files)].sort();
}

/** Reject files/symlinks outside the explicit source-only allowlist. */
export async function assertSourcePayloadShape(sourceDir) {
  const expected = await sourcePayloadFiles(sourceDir);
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

const SENSITIVE_SOURCE_PATTERNS = [
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["OpenRouter key", /\bsk-or-v1-[A-Za-z0-9_-]{20,}/],
  ["credentialed Mongo URI", /mongodb:\/\/[^/\s"'`]+:[^/@\s"'`]+@/],
  ["private macOS path", /\/Users\/[A-Za-z][^/\s"'`]*/],
  [
    "private Linux path",
    /\/home\/[A-Za-z][A-Za-z0-9_-]*\/(?:Downloads|Desktop|Documents)\//,
  ],
  ["inline long password argument", /(?:^|[\s"'`])-p\s+[A-Za-z0-9]{16,}/m],
];

/** Fail closed before a source snapshot can import credentials/private paths. */
export async function assertNoSensitivePayload(sourceDir) {
  for (const file of await sourcePayloadFiles(sourceDir)) {
    const content = await readFile(path.join(sourceDir, file), "utf8");
    for (const [label, pattern] of SENSITIVE_SOURCE_PATTERNS) {
      if (pattern.test(content)) {
        throw new Error(`sensitive ${label} found in source payload: ${file}`);
      }
    }
  }
}

/**
 * Source-only checksum independent of the checkout/target directory.
 *
 * Each line is `<file sha256>  <relative POSIX path>\n`; the final digest is
 * SHA-256 of the sorted lines.
 */
export async function sourcePayloadChecksum(sourceDir) {
  const files = await sourcePayloadFiles(sourceDir);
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

function inventoryFile(specFile) {
  const normalized = posixPath(specFile).replace(/^\.?\//, "");
  return normalized.startsWith("tests/") ? normalized : `tests/${normalized}`;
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

function walkSuite(suite, parents, file, out) {
  const ownTitle =
    suite.title && suite.title !== suite.file ? String(suite.title) : "";
  const titleParents = ownTitle ? [...parents, ownTitle] : parents;
  for (const spec of suite.specs ?? []) {
    const normalizedFile = inventoryFile(spec.file || file || "");
    const titlePath = [...titleParents, String(spec.title)].filter(Boolean);
    for (const test of spec.tests ?? []) {
      const project = String(test.projectName || test.projectId || "");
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
    walkSuite(child, titleParents, suite.file || file, out);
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
  const tests = [];
  for (const suite of report.suites ?? []) {
    walkSuite(suite, [], suite.file || "", tests);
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

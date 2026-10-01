import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  formatFinding,
  scanText,
  scanTrackedText,
} from "./publication-guard.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = path.join(root, "scripts/lib/publication-guard.mjs");
// All credential fixtures below are invented and assembled so the tracked test
// source does not itself contain plausible credentials or personal paths.
const randomLooking = "Abcdefghijklmnop" + "1234567890ZYXWVUT";
const githubToken = "ghp_" + "A1b2C3".repeat(6);

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qa-publication-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}

function track(dir, ...files) {
  execFileSync("git", ["add", "--", ...files], { cwd: dir });
}

const examples = [
  ["private-key", ["-----BEGIN ", "RSA ", "PRIVATE KEY-----"].join("")],
  ["private-key", ["-----BEGIN ", "OPENSSH ", "PRIVATE KEY-----"].join("")],
  ["private-key", ["-----BEGIN ", "PGP PRIVATE KEY BLOCK-----"].join("")],
  ["aws-access-key", "AKIA" + "A1B2C3D4E5F6G7H8"],
  ["github-token", githubToken],
  ["github-token", "github_pat_" + randomLooking],
  ["gitlab-token", "glpat-" + randomLooking],
  ["slack-token", "xoxb-" + randomLooking],
  ["npm-token", "npm_" + "aB1234".repeat(6)],
  ["google-api-key", "AIza" + "aB12345".repeat(5)],
  ["provider-api-key", "sk-proj-" + randomLooking],
  ["provider-api-key", "sk-or-v1-" + randomLooking],
  ["provider-api-key", "sk-ant-api03-" + randomLooking],
  ["provider-api-key", "sk_live_" + randomLooking],
  [
    "credentialed-url",
    "mongodb+srv://fixture:" + randomLooking + "@example.test/db",
  ],
  [
    "credentialed-url",
    "postgres://fixture:" + randomLooking + "@example.test/db",
  ],
  ["inline-password", "tool -p " + randomLooking],
  ["inline-password", "tool --password=" + randomLooking],
  ["literal-credential", "export API_KEY=" + randomLooking],
  ["literal-credential", JSON.stringify({ password: randomLooking })],
  ["literal-credential", JSON.stringify({ mongoPassword: randomLooking })],
  ["literal-credential", 'const accessToken = "' + randomLooking + '";'],
  [
    "personal-absolute-path",
    ["", "Users", "fixture-person", "project"].join("/"),
  ],
  [
    "personal-absolute-path",
    ["", "home", "fixture-person", "project"].join("/"),
  ],
  [
    "personal-absolute-path",
    ["C:", "Users", "fixture-person", "project"].join("\\"),
  ],
  [
    "personal-absolute-path",
    JSON.stringify(["C:", "Users", "fixture-person", "project"].join("\\")),
  ],
  ["personal-absolute-path", ["", "Users", "fixture-person"].join("/")],
  ["personal-absolute-path", ["", "home", "fixture-person"].join("/")],
  ["personal-absolute-path", ["C:", "Users", "fixture-person"].join("\\")],
  [
    "personal-mounted-path",
    ["", "mnt", "disk", "___PROGRAMS", "project"].join("/"),
  ],
];

for (const [index, [rule, value]] of examples.entries()) {
  test(`detects synthetic ${rule} example ${index + 1} without storing its value`, () => {
    const findings = scanText("docs/example.md", "safe heading\n" + value);
    assert.ok(findings.some((finding) => finding.rule === rule));
    for (const finding of findings) {
      assert.deepEqual(Object.keys(finding).sort(), ["file", "line", "rule"]);
      assert.equal(finding.line, 2);
      assert.equal(formatFinding(finding).includes(value), false);
    }
  });
}

test("accepts explicit placeholders and code references without broad exemptions", () => {
  const safe = [
    'API_KEY="${PROVIDER_KEY}"',
    "API_KEY=YOUR_API_KEY",
    "PASSWORD=REPLACE_WITH_PASSWORD",
    'password: process.env.E2E_ADMIN_PASSWORD?.trim() || "";',
    'accessToken: process.env.E2E_ACCESS_TOKEN?.trim() || "";',
    "mongodb://fixture:${DB_PASSWORD}@example.test/db",
    "postgres://fixture:<password>@example.test/db",
    "tool --password=$LONG_PASSWORD_VARIABLE",
    "tool -p tsconfig.build.json",
    "docker run -p 127.0.0.1:27017:27017 mongo:7",
    "/path/to/upstream/e2e",
    "relative/source/dir",
  ].join("\n");
  assert.deepEqual(scanText("env.example", safe), []);
  // A plausible provider token is still detected beside a placeholder marker.
  assert.ok(scanText("fixtures/test.md", "YOUR_API_KEY=" + githubToken).length);
});

test("tracks all text extensions, working-tree edits, env examples and unusual filenames", async (t) => {
  const dir = await fixture(t);
  const names = [
    "README.md",
    "manifest.json",
    ".env.example",
    "env.example",
    "with space\nand-newline.txt",
  ];
  for (const name of names) await writeFile(path.join(dir, name), "safe\n");
  await writeFile(path.join(dir, "binary.bin"), Buffer.from([0, 1, 2, 3]));
  await writeFile(path.join(dir, "deleted.txt"), "safe");
  track(dir, ...names, "binary.bin", "deleted.txt");
  for (const name of names)
    await writeFile(path.join(dir, name), "safe\n" + githubToken);
  await rm(path.join(dir, "deleted.txt"));
  await writeFile(path.join(dir, "untracked.txt"), githubToken);
  const result = await scanTrackedText(dir);
  assert.equal(result.textFiles, names.length);
  assert.equal(result.binaryFiles, 1);
  assert.equal(result.findings.length, names.length);
  assert.deepEqual(
    new Set(result.findings.map((hit) => hit.file)),
    new Set(names),
  );
  const run = spawnSync(process.execPath, [cli], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr.includes(githubToken), false);
  assert.equal(run.stderr.trim().split("\n").length, names.length);
  for (const line of run.stderr.trim().split("\n")) {
    const [rule, quotedFile, number] = line.split("\t");
    assert.equal(rule, "github-token");
    assert.ok(names.includes(JSON.parse(quotedFile)));
    assert.equal(number, "2");
  }
});

test("does not follow symlinks and scans a link's own target text", async (t) => {
  const dir = await fixture(t);
  const external = await fixture(t);
  await writeFile(path.join(external, "outside.txt"), githubToken);
  await symlink(path.join(external, "outside.txt"), path.join(dir, "link.txt"));
  const personalTarget = ["", "Users", "fixture-person", "absent"].join("/");
  await symlink(personalTarget, path.join(dir, "personal-link"));
  track(dir, "link.txt", "personal-link");
  const result = await scanTrackedText(dir);
  assert.deepEqual(result.findings, [
    { rule: "personal-absolute-path", file: "personal-link", line: 1 },
  ]);
});

test("CLI handles a clean tree and fails safely outside Git", async (t) => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "README.md"), "safe text");
  track(dir, "README.md");
  let result = spawnSync(process.execPath, [cli], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /1 tracked text files/);
  assert.match(result.stdout, /Not a full secret audit/);
  await rm(path.join(dir, ".git"), { recursive: true });
  result = spawnSync(process.execPath, [cli], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, 'publication-scan-error\t"."\t0\n');
});

test("ignore rules protect env variants and scan outputs but preserve examples", async (t) => {
  const dir = await fixture(t);
  await writeFile(
    path.join(dir, ".gitignore"),
    await readFile(path.join(root, ".gitignore")),
  );
  for (const name of [
    ".env",
    ".env.local",
    ".env.production.local",
    "env.prod",
    "nested/.env.test",
    "gitleaks.json",
    ".gitleaks.json",
    "gitleaks-report.json",
    "gitleaks.redacted.json",
    "secret-scan-results/report.json",
  ]) {
    const result = spawnSync("git", ["check-ignore", "--quiet", name], {
      cwd: dir,
    });
    assert.equal(result.status, 0, name);
  }
  for (const name of [
    "packages/control/src/env.ts",
    "packages/control/src/env.test.ts",
    "env.example",
    ".env.example",
    "nested/.env.example",
    "env.dev.example",
    ".env.test.example",
  ]) {
    const result = spawnSync("git", ["check-ignore", "--quiet", name], {
      cwd: dir,
    });
    assert.equal(result.status, 1, name);
  }
});

test("publication guard and fixtures themselves have no selected patterns", async () => {
  for (const file of [
    "scripts/lib/publication-guard.mjs",
    "scripts/lib/publication-guard.test.mjs",
  ]) {
    assert.deepEqual(
      scanText(file, await readFile(path.join(root, file), "utf8")),
      [],
    );
  }
});

test("importer requires an explicit source before reading any manifest or source", async (t) => {
  const dir = await fixture(t);
  const env = { ...process.env };
  delete env.MARACUYA_E2E_SOURCE;
  const importer = path.join(root, "scripts/sync-maracuya-pack.mjs");
  for (const value of [undefined, "", "   "]) {
    if (value !== undefined) env.MARACUYA_E2E_SOURCE = value;
    const result = spawnSync(process.execPath, [importer], {
      cwd: dir,
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^MARACUYA_E2E_SOURCE is required\./);
    assert.equal(result.stderr.includes("ENOENT"), false);
    assert.equal(result.stderr.includes("at "), false);
  }
});

test("explicit importer source is used instead of any manifest-machine path", async (t) => {
  const dir = await fixture(t);
  const source = path.join(dir, "explicit upstream ");
  await mkdir(path.join(source, "scripts"), { recursive: true });
  await mkdir(path.join(dir, "packs/maracuya"), { recursive: true });
  await writeFile(
    path.join(source, "scripts/suite-meta.mjs"),
    'export const suiteVersion = "explicit-source-version";',
  );
  await writeFile(
    path.join(dir, "packs/maracuya/manifest.json"),
    JSON.stringify({
      source: { path: "unused-machine-path", suiteVersion: "expected-version" },
      runtime: { sourceDir: "snapshot", inventoryPath: "inventory.json" },
    }),
  );
  for (const selected of [source, path.relative(dir, source)]) {
    const result = spawnSync(
      process.execPath,
      [path.join(root, "scripts/sync-maracuya-pack.mjs")],
      {
        cwd: dir,
        env: { ...process.env, MARACUYA_E2E_SOURCE: selected },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /upstream suite version differs: expected expected-version, got explicit-source-version/,
    );
    assert.equal(result.stderr.includes("ENOENT"), false);
  }
});

test("public manifest retains immutable provenance without a machine path", async () => {
  const manifest = JSON.parse(
    await readFile(path.join(root, "packs/maracuya/manifest.json"), "utf8"),
  );
  assert.equal(Object.hasOwn(manifest.source, "path"), false);
  assert.match(manifest.source.commit, /^[a-f0-9]{40}$/);
  assert.match(manifest.source.sourceOnlyChecksum, /^[a-f0-9]{64}$/);
  assert.equal(manifest.source.checksumAlgorithm, "sha256-file-list-v1");
});

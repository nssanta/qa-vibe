import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";

const root = path.resolve("packs/maracuya");
const source = path.join(root, "source-v8");
const manifest = JSON.parse(
  await readFile(path.join(root, "manifest.json"), "utf8"),
);
const suite = JSON.parse(
  await readFile(path.join(source, "suite-manifest.json"), "utf8"),
);

async function payloadFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await payloadFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

for (const forbidden of [
  ".env",
  ".env.example",
  ".auth",
  "node_modules",
  "playwright-report",
  "test-results",
]) {
  if (existsSync(path.join(source, forbidden))) {
    throw new Error(`Forbidden pack payload: ${forbidden}`);
  }
}

const top = await readdir(source);
if (top.some((name) => name.startsWith(".env"))) {
  throw new Error("Environment files must not be imported");
}

const checksumLines = [];
for (const file of await payloadFiles(source)) {
  const digest = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  checksumLines.push(`${digest}  ${path.relative(process.cwd(), file)}\n`);
}
const payloadChecksum = createHash("sha256")
  .update(checksumLines.join(""))
  .digest("hex");
if (payloadChecksum !== manifest.source.sourceOnlyChecksum) {
  throw new Error(
    `Pack checksum differs: expected ${manifest.source.sourceOnlyChecksum}, got ${payloadChecksum}`,
  );
}

if (
  suite.acceptanceProjects.length !== manifest.expected.playwrightProjects ||
  suite.nonAcceptance.length !== manifest.expected.nonAcceptance ||
  (suite.expectedFailures?.length ?? 0) !== 0
) {
  throw new Error("Suite manifest counts differ from pack provenance");
}

const audit = spawnSync(process.execPath, ["scripts/check-suite.mjs"], {
  cwd: source,
  encoding: "utf8",
});
if (audit.status !== 0) {
  process.stderr.write(audit.stdout || "");
  process.stderr.write(audit.stderr || "");
  process.exit(audit.status ?? 1);
}

const list = spawnSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  [
    "playwright",
    "test",
    "--list",
    "--reporter=line",
    "--config=playwright.config.ts",
  ],
  { cwd: source, encoding: "utf8", env: { ...process.env, QA_ENV: "dev" } },
);
if (list.status !== 0) {
  process.stderr.write(list.stdout || "");
  process.stderr.write(list.stderr || "");
  process.exit(list.status ?? 1);
}
const total = list.stdout.match(/Total:\s+(\d+)\s+tests?/i);
if (!total || Number(total[1]) !== manifest.expected.acceptanceTests) {
  throw new Error(
    `Expected ${manifest.expected.acceptanceTests} acceptance tests, got ${total?.[1] ?? "unknown"}`,
  );
}

console.log(
  `[MARACUYA_PACK] PASS version=${manifest.version} tests=${total[1]} projects=${suite.acceptanceProjects.length} nonAcceptance=${suite.nonAcceptance.length}`,
);

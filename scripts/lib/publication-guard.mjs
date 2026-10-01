import { execFileSync } from "node:child_process";
import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Deliberately small, reviewable checks. This is not an entropy scan, a history
// scan, or a replacement for a dedicated secret scanner and release review.
// No path exemptions: documentation, JSON, env examples and tests are scanned.
const RULES = [
  [
    "private-key",
    /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED) )?PRIVATE KEY-----|-----BEGIN (?:PGP) PRIVATE KEY BLOCK-----/,
  ],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  [
    "github-token",
    /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{30,})\b/,
  ],
  ["gitlab-token", /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36,}\b/],
  ["google-api-key", /\bAIza[A-Za-z0-9_-]{35}\b/],
  [
    "provider-api-key",
    /\b(?:sk-(?:proj-|svcacct-|or-v1-|ant-api\d+-)?[A-Za-z0-9_-]{32,}|[rs]k_live_[A-Za-z0-9]{20,})\b/,
  ],
  [
    "personal-absolute-path",
    /(?:\/(?:Users|home)\/[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/|(?=[\s"'`]|$))|[A-Za-z]:[\\/]+Users[\\/]+[A-Za-z0-9][A-Za-z0-9_.-]*(?:[\\/]+|(?=[\s"'`]|$)))/,
  ],
  [
    "personal-mounted-path",
    /\/(?:mnt|media|Volumes)\/[A-Za-z0-9][^\s"'`<>]*\/(?:Desktop|Documents|Downloads|___PROGRAMS)\//,
  ],
];

// Only complete placeholder values are accepted, never a substring in a token.
function isPlaceholder(value) {
  return /^(?:\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}|\$[A-Za-z_][A-Za-z0-9_]*|<[A-Za-z][A-Za-z0-9_ -]*>|(?:YOUR|REPLACE_WITH|CHANGE_ME)[_-][A-Z_]+)$/.test(
    value,
  );
}

/** Return only locations and rule IDs; never retain matching values. */
export function scanText(file, content) {
  const findings = [];
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    const hit = new Set();
    for (const [rule, pattern] of RULES) {
      if (pattern.test(line)) hit.add(rule);
    }
    for (const match of line.matchAll(
      /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|rediss|amqps?|https?):\/\/([^/\s"'`]+?):([^/@\s"'`]+)@/g,
    )) {
      if (!isPlaceholder(match[2])) hit.add("credentialed-url");
    }
    for (const match of line.matchAll(
      /(?:^|[\s"'`])(?:-p\s+["']?([A-Za-z0-9]{16,})(?=[\s"'`;]|$)|--password(?:=|\s+)["']?([^\s"'`;]+))/g,
    )) {
      const value = match[1] ?? match[2];
      if (value.length >= 12 && !isPlaceholder(value)) {
        hit.add("inline-password");
      }
    }
    // Long literal credentials in env files, examples, shell exports and JSON.
    // Requiring a long mixed-case/alphanumeric literal avoids flagging ordinary
    // references and short negative-test passwords; shorter secrets can escape.
    for (const match of line.matchAll(
      /(?:^|[\s,{])(?:export\s+)?["']?(?:[A-Za-z][A-Za-z0-9_-]*)?(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|vault[_-]?key)["']?\s*[:=]\s*(?:["']([A-Za-z0-9_+/=.!-]{24,})["']|([A-Za-z0-9_+/=!-]{24,})(?=\s*(?:#|$)))/gi,
    )) {
      const value = match[1] ?? match[2];
      if (
        !isPlaceholder(value) &&
        /[a-z]/.test(value) &&
        /[A-Z]/.test(value) &&
        /\d/.test(value) &&
        new Set(value).size >= 12
      ) {
        hit.add("literal-credential");
      }
    }
    for (const rule of hit) findings.push({ rule, file, line: index + 1 });
  }
  return findings;
}

/** Scan working-tree contents of Git-tracked files, including new staged files. */
export async function scanTrackedText(repoRoot) {
  const output = execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  const findings = [];
  let textFiles = 0;
  let binaryFiles = 0;
  for (const file of [...new Set(output.split("\0").filter(Boolean))].sort()) {
    const full = path.join(repoRoot, file);
    try {
      const stat = await lstat(full);
      // Inspect the link itself; never follow a tracked symlink outside the repo.
      if (stat.isSymbolicLink()) {
        findings.push(...scanText(file, await readlink(full)));
        textFiles++;
      } else if (stat.isFile()) {
        const buffer = await readFile(full);
        if (buffer.includes(0)) {
          binaryFiles++;
          continue;
        }
        findings.push(...scanText(file, buffer.toString("utf8")));
        textFiles++;
      }
    } catch (error) {
      // A tracked deletion has no publishable working-tree contents. Other read
      // errors must fail closed without printing an error containing file data.
      if (error.code !== "ENOENT") {
        findings.push({ rule: "unreadable-file", file, line: 0 });
      }
    }
  }
  return { findings, textFiles, binaryFiles };
}

export function formatFinding({ rule, file, line }) {
  // JSON quoting prevents filenames with newlines/control codes forging output.
  return `${rule}\t${JSON.stringify(file)}\t${line}`;
}

async function main() {
  try {
    const { findings, textFiles, binaryFiles } = await scanTrackedText(
      process.cwd(),
    );
    if (findings.length) {
      for (const finding of findings) console.error(formatFinding(finding));
      process.exitCode = 1;
      return;
    }
    console.log(
      `Publication guard: no selected patterns in ${textFiles} tracked text files (${binaryFiles} binary files skipped). Not a full secret audit.`,
    );
  } catch {
    // Do not echo Git stderr or an exception stack: either could contain data.
    console.error('publication-scan-error\t"."\t0');
    process.exitCode = 2;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}

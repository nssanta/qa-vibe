import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT ?? 8092);
const IMAGE = process.env.QA_FIXTURE_JOB_IMAGE ?? "qa-fixture-job:local-v8";
const MAX_CODE_BYTES = 16 * 1024;
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const JOB_TIMEOUT_MS = 45_000;
const SAFE_ID = /^[a-zA-Z0-9._-]{1,180}$/;

function docker(args, { timeoutMs = JOB_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`docker ${args[0]} timed out`));
    }, timeoutMs);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`docker ${args[0]} failed (${code}): ${(stderr || stdout).slice(-2000)}`));
    });
  });
}

/** Reads a job artifact through the Docker API without `docker cp`. Docker's
 * archive endpoint cannot copy a nested path from a read-only-root container
 * on this host, while `exec cat` reads the same private tmpfs directly. */
function dockerRead(container, path) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      ["exec", "--user", "10001:10001", container, "/bin/sh", "-c", `cat ${path}`],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => { chunks.push(chunk); });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`docker exec read failed (${code}): ${stderr.slice(-1000)}`));
    });
  });
}

/** Writes through the running container's own tmpfs; docker cp cannot do this
 * when --read-only is enabled even though /work is an explicit tmpfs mount. */
function dockerWrite(container, path, body) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      ["exec", "-i", "--user", "10001:10001", container, "/bin/sh", "-c", `umask 077; cat > ${path}`],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker exec write failed (${code}): ${stderr.slice(-1000)}`));
    });
    child.stdin.end(body);
  });
}

async function ensureImage() {
  try {
    await docker(["image", "inspect", IMAGE], { timeoutMs: 15_000 });
  } catch {
    await docker(["build", "--pull=false", "-t", IMAGE, "/srv/job"], { timeoutMs: 300_000 });
  }
}

async function bodyJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 40 * 1024 * 1024) throw new Error("request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function validateInput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("body must be an object");
  if (typeof raw.code !== "string" || raw.code.trim() === "" || Buffer.byteLength(raw.code) > MAX_CODE_BYTES) {
    throw new Error(`code must be a non-empty string up to ${MAX_CODE_BYTES} bytes`);
  }
  const inputs = raw.inputs === undefined ? [] : raw.inputs;
  if (!Array.isArray(inputs) || inputs.length > 10) throw new Error("inputs must contain at most 10 files");
  let total = 0;
  const parsedInputs = inputs.map((input) => {
    if (!input || typeof input !== "object" || !SAFE_ID.test(input.id ?? "") || typeof input.base64 !== "string") {
      throw new Error("each input requires safe id and base64");
    }
    const bytes = Buffer.from(input.base64, "base64");
    total += bytes.byteLength;
    return { id: input.id, bytes };
  });
  if (total > MAX_INPUT_BYTES) throw new Error("input files exceed 25 MiB total");
  return { code: raw.code, inputs: parsedInputs };
}

async function generate(raw) {
  const input = validateInput(raw);
  const runId = `qa-fixture-${randomUUID()}`;
  const stage = await mkdtemp(join(tmpdir(), "qa-fixture-"));
  try {
    await mkdir(join(stage, "input"));
    await writeFile(join(stage, "job.mjs"), input.code, { mode: 0o600 });
    for (const asset of input.inputs) {
      await writeFile(join(stage, "input", `${asset.id}.bin`), asset.bytes, { mode: 0o600 });
    }
    await docker([
      "create", "--name", runId,
      "--network", "none", "--read-only",
      "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
      "--tmpfs", "/work:rw,noexec,nosuid,size=64m,mode=1777",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--pids-limit", "64", "--memory", "512m", "--cpus", "1",
      "--user", "10001:10001", "--entrypoint", "/bin/sh", IMAGE,
      "-c", "while :; do sleep 60; done",
    ]);
    await docker(["start", runId], { timeoutMs: 15_000 });
    // Bare imports in user code resolve through this link. It is created by the
    // trusted broker, not by the job, and lives only in /work tmpfs.
    await docker(["exec", "--user", "10001:10001", runId, "/bin/sh", "-c", "ln -s /app/node_modules /work/node_modules"]);
    await dockerWrite(runId, "/work/job.mjs", await readFile(join(stage, "job.mjs")));
    await docker(["exec", "--user", "10001:10001", runId, "/bin/sh", "-c", "test -s /work/job.mjs"]);
    if (input.inputs.length > 0) {
      await docker(["exec", "--user", "10001:10001", runId, "/bin/sh", "-c", "mkdir -p /work/input && chmod 700 /work/input"]);
      for (const asset of input.inputs) {
        await dockerWrite(runId, `/work/input/${asset.id}.bin`, asset.bytes);
      }
    }
    await docker([
      "exec", "--user", "10001:10001", runId,
      "node", "--permission", "--allow-fs-read=/work", "--allow-fs-read=/app",
      // Node 24 grants path permissions literally: a permission for
      // /work/output does not permit creating files below it. /work is still
      // a disposable 64 MiB tmpfs, so this does not expose host data.
      "--allow-fs-write=/work", "/app/job-runner.mjs",
    ]);
    const meta = JSON.parse((await dockerRead(runId, "/work/output/meta.json")).toString("utf8"));
    const body = await dockerRead(runId, "/work/output/payload.bin");
    if (!meta || typeof meta.name !== "string" || typeof meta.mimeType !== "string" || body.byteLength === 0 || body.byteLength > MAX_OUTPUT_BYTES) {
      throw new Error("fixture job returned invalid output");
    }
    return { name: meta.name, mimeType: meta.mimeType, base64: body.toString("base64") };
  } finally {
    await docker(["rm", "-f", runId], { timeoutMs: 15_000 }).catch(() => {});
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  await ensureImage();
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true, image: IMAGE });
    if (req.method !== "POST" || req.url !== "/generate") return json(res, 404, { error: "not found" });
    try {
      json(res, 201, await generate(await bodyJson(req)));
    } catch (error) {
      json(res, 422, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  server.listen(PORT, "0.0.0.0", () => console.log(`fixture sandbox listening on ${PORT}`));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});

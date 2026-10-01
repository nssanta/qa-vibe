import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { MongoClient } from "mongodb";
import { startFixture } from "./platform-fixture.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const smokeSteps = [
  { type: "open_page", path: "/" },
  { type: "element_visible", selector: "h1", name: "Store heading" },
  { type: "expect_text", selector: "h1", contains: "Atlas Store" },
  { type: "expect_no_errors" },
];
export const orderSteps = [
  { type: "open_page", path: "/" },
  {
    type: "fill",
    selector: "#name",
    value: "QA Engineer",
    name: "Enter a test name",
  },
  {
    type: "click",
    selector: "button[type=submit]",
    name: "Create a local demo order",
  },
  {
    type: "expect_text",
    selector: "#result",
    contains: "Order ready for QA Engineer",
  },
  { type: "open_page", path: "/" },
  {
    type: "expect_text",
    selector: "#result",
    contains: "Order ready for QA Engineer",
  },
  { type: "expect_no_errors" },
];

/** Starts real MongoDB, API and Playwright runner; never uses the caller's database or .env. */
export async function startPlatform({
  port = 8091,
  sampleHistory = false,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Demo port must be an integer from 1 to 65535");
  }
  // Never attach to or seed another process's application. The child readiness
  // check below also handles a new listener racing this initial reservation.
  await new Promise((resolve, reject) => {
    const reservation = createServer();
    reservation.once("error", (error) =>
      reject(new Error(`Demo port ${port} is unavailable: ${error.code}`)),
    );
    reservation.listen(port, "127.0.0.1", () =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const work = await mkdtemp(join(tmpdir(), "qa-vibe-platform-"));
  let mongo, fixture, child, client;
  let output = "";
  const stop = async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 12000)),
      ]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await client?.close();
    await fixture?.close();
    await mongo?.stop();
    await rm(work, { recursive: true, force: true });
  };
  try {
    const binary = {
      version: "7.0.24",
      downloadDir:
        process.env.MONGOMS_DOWNLOAD_DIR ||
        join(ROOT, "node_modules/.cache/mongodb-binaries"),
    };
    // MongoDB's Debian 12 binary is compatible with Debian 13, for which 7.x has no build.
    if (process.platform === "linux") {
      const os = await readFile("/etc/os-release", "utf8").catch(() => "");
      if (/ID=debian/.test(os) && /VERSION_ID="13"/.test(os))
        binary.os = { os: "linux", dist: "debian", release: "12" };
    }
    mongo = await MongoMemoryServer.create({
      binary,
      instance: {
        ip: "127.0.0.1",
        args: [
          "--nounixsocket",
          "--setParameter",
          "diagnosticDataCollectionEnabled=false",
        ],
      },
    });
    fixture = await startFixture();
    const baseURL = `http://127.0.0.1:${port}`;
    // Deliberate allowlist: no account, LLM, webhook or database credentials inherited.
    const env = Object.fromEntries(
      [
        "PATH",
        "HOME",
        "TMPDIR",
        "TEMP",
        "SystemRoot",
        "COMSPEC",
        "PLAYWRIGHT_BROWSERS_PATH",
        "QA_BROWSER_EXECUTABLE_PATH",
      ]
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]]),
    );
    Object.assign(env, {
      PORT: String(port),
      QA_PANEL_ACCESS_MODE: "local",
      INTERNAL_SECRET: "",
      QA_MONGO_URI: mongo.getUri(),
      QA_DB_NAME: "qa_vibe_demo",
      QA_E2E_DIR: join(ROOT, "packages/e2e"),
      QA_PANEL_DIR: join(ROOT, "packages/panel/dist"),
      QA_ARTIFACTS_DIR: join(work, "artifacts"),
      QA_TEST_ASSETS_DIR: join(work, "assets"),
      QA_AUTO_DIAGNOSE: "0",
      QA_DAILY_CRON: "",
      QA_ENV: "local",
      E2E_CODE_STRATEGY: "none",
      QA_LOAD_ENV: "0",
      QA_ALLOW_CREDIT_SPEND: "0",
      QA_ALLOW_DESTRUCTIVE: "0",
      QA_AUTH_DIR: join(work, "auth"),
      WEB_URL: fixture.url,
      API_URL: `${fixture.url}/api`,
      ADMIN_URL: fixture.url,
      TELEGRAM_URL: fixture.url,
    });
    child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: join(ROOT, "packages/control"),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const record = (chunk) => {
      output = (output + chunk.toString()).slice(-100000);
    };
    child.stdout.on("data", record);
    child.stderr.on("data", record);
    child.on("error", record);
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null)
        throw new Error(`Control plane exited: ${output}`);
      try {
        if (
          output.includes("qa-control listening") &&
          (await fetch(`${baseURL}/health`)).ok
        )
          break;
      } catch {
        /* startup */
      }
      if (attempt === 149)
        throw new Error(`Control plane startup timeout: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const api = async (path, method = "GET", body) => {
      const response = await fetch(`${baseURL}/api/v1/qa${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const value = await response.json();
      if (!response.ok)
        throw new Error(
          `${method} ${path}: ${response.status} ${JSON.stringify(value)}`,
        );
      return value;
    };
    const { project } = await api("/projects/active");
    await api(`/projects/${project._id}`, "PUT", {
      name: "Atlas Store · Demo",
      note: "Local demonstration only. Historical metrics are synthetic sample data; new runs execute against the loopback fixture.",
    });
    const { target } = await api(`/projects/${project._id}/targets`, "POST", {
      name: "Local sandbox",
      env: "local",
      riskClass: "safe",
      webUrl: fixture.url,
      apiUrl: `${fixture.url}/api`,
      adminUrl: fixture.url,
      sessionCookieDomain: "127.0.0.1",
    });
    const scenarios = [];
    for (const [title, steps, suite] of [
      ["Homepage smoke", smokeSteps, "smoke"],
      ["Order form and persistence", orderSteps, "regression"],
      [
        "Page health check",
        [smokeSteps[0], { type: "expect_no_errors" }],
        "smoke",
      ],
    ]) {
      const { scenario } = await api("/custom-scenarios", "POST", {
        title,
        steps,
        suites: [suite],
        envPolicy: { local: "full", dev: "full", prod: "skip" },
        description: "Safe example using only the bundled local fixture.",
      });
      scenarios.push(scenario);
    }
    client = await MongoClient.connect(mongo.getUri());
    const db = client.db("qa_vibe_demo");
    if (sampleHistory) {
      const now = Date.now();
      const runs = Array.from({ length: 16 }, (_, index) => {
        const seq = index + 1,
          failed = [2, 6, 11].includes(index),
          startedAt = new Date(now - (16 - index) * 3600000);
        return {
          seq,
          projectId: project._id,
          suite: index % 3 ? "smoke" : "regression",
          env: "local",
          platforms: "",
          trigger: { type: "api", actor: "Synthetic demo history" },
          status: failed ? "failed" : "passed",
          createdAt: startedAt,
          startedAt,
          finishedAt: new Date(+startedAt + 8100 + index * 270),
          scenarios: scenarios.map((s) => s.id),
          stats: {
            passed: failed ? 2 : 3,
            failed: failed ? 1 : 0,
            skipped: 0,
            flaky: 0,
          },
          perTest: scenarios.map((s, i) => ({
            scenarioId: s.id,
            title: s.title,
            project: "chromium",
            status: failed && i === 1 ? "failed" : "passed",
            durationMs: 2500 + i * 550,
            ...(failed && i === 1
              ? {
                  error:
                    "Synthetic example: order status was not visible before timeout",
                }
              : {}),
          })),
        };
      });
      await db.collection("runs").insertMany(runs);
      await db
        .collection("counters")
        .updateOne(
          { _id: "runSeq" },
          { $set: { value: runs.length } },
          { upsert: true },
        );
    }
    return {
      baseURL,
      fixtureURL: fixture.url,
      projectId: project._id,
      targetId: target.id,
      scenarios,
      db,
      api,
      stop,
      logs: () => output,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

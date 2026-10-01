import assert from "node:assert/strict";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { ROOT, startPlatform } from "./platform-harness.mjs";

// Explicit opt-in example, never imported by the default test/check suite.
// The upstream application is expressly intended for automated acceptance tests:
// https://github.com/saucelabs/the-internet
// Keep the target fixed: do not point practice mutations at a production site.
const strictHealth = process.argv.includes("--strict-health");
for (const arg of process.argv.slice(2)) {
  if (arg !== "--strict-health") throw new Error(`Unknown option: ${arg}`);
}
const targetOrigin = "https://the-internet.herokuapp.com";
const targetURL = `${targetOrigin}/dynamic_controls`;
const scenarioInput = JSON.parse(
  await readFile(
    join(
      ROOT,
      strictHealth
        ? "examples/the-internet-strict-health.json"
        : "examples/the-internet-functional.json",
    ),
    "utf8",
  ),
);
const directory = resolve(
  process.env.QA_EXTERNAL_OUTPUT_DIR ||
    join(
      ROOT,
      strictHealth
        ? "platform-results/external-strict"
        : "platform-results/external",
    ),
);
await mkdir(directory, { recursive: true });
console.log(`Opt-in public practice test: ${targetURL}`);
console.log("One isolated guest scenario. No accounts or shared data changes.");
const app = await startPlatform({
  port: Number(process.env.QA_DEMO_PORT || 8099),
  sampleHistory: false,
  inheritProxy: true,
});
let browser;
try {
  const { project } = await app.api("/projects", "POST", {
    name: "The Internet · Public practice",
    note: "Live public automation-practice site. Real execution results only; no synthetic run history.",
  });
  await app.api(`/projects/${project._id}/activate`, "POST");
  const { target } = await app.api(`/projects/${project._id}/targets`, "POST", {
    name: "Public practice · The Internet",
    env: "demo",
    riskClass: "safe",
    webUrl: targetOrigin,
  });
  const { scenario } = await app.api(
    "/custom-scenarios",
    "POST",
    scenarioInput,
  );
  const { seq } = await app.api("/runs", "POST", {
    env: "demo",
    targetId: target.id,
    scenarios: [scenario.id],
  });
  console.log(`QA Vibe run #${seq} queued through the control-plane API`);
  let run;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    run = (await app.api(`/runs/${seq}`)).run;
    if (!["queued", "running"].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const events = [];
  let after;
  while (true) {
    const page = await app.api(
      `/runs/${seq}/log?limit=500${after ? `&after=${encodeURIComponent(after)}` : ""}`,
    );
    events.push(...page.events);
    if (!page.hasMore) break;
    assert.ok(
      page.nextAfter && page.nextAfter !== after,
      "Event log cursor must advance",
    );
    after = page.nextAfter;
  }
  await writeFile(join(directory, "run.json"), JSON.stringify(run, null, 2));
  await writeFile(
    join(directory, "events.json"),
    JSON.stringify(events, null, 2),
  );
  await writeFile(join(directory, "control.log"), app.logs());
  const namedSteps = events.filter(
    (event) =>
      event.type === "step-end" && event.payload?.category === "test.step",
  );
  const testEnds = events.filter((event) => event.type === "test-end");
  assert.equal(run.executionContext.targetId, target.id);
  assert.equal(run.executionContext.target.webUrl, targetOrigin);
  assert.equal(run.executionContext.target.env, "demo");
  assert.equal(run.executionContext.target.riskClass, "safe");
  assert.equal(run.executionContext.projectId, project._id);
  assert.equal(run.projectId, project._id);
  assert.deepEqual(run.snapshot.scenarios[0].steps, scenario.steps);
  // Preserve authentic reports and media before the isolated harness cleans up.
  await cp(
    join(app.artifactsDir, `run-${seq}`),
    join(directory, "artifacts", `run-${seq}`),
    { recursive: true },
  );
  const reportPath = `/artifacts/run-${seq}/html-report/index.html`;
  const report = await fetch(`${app.baseURL}${reportPath}`);
  assert.equal(
    report.status,
    200,
    "The real Playwright HTML report must be available",
  );
  assert.match(report.headers.get("content-type"), /text\/html/);

  browser = await chromium.launch({
    headless: true,
    ...(process.env.QA_BROWSER_EXECUTABLE_PATH
      ? { executablePath: process.env.QA_BROWSER_EXECUTABLE_PATH }
      : {}),
  });
  const panel = await browser.newPage({
    viewport: { width: 1440, height: 1050 },
    deviceScaleFactor: 1,
  });
  const panelErrors = [];
  panel.on("pageerror", (error) => panelErrors.push(error.message));
  await panel.emulateMedia({ reducedMotion: "reduce" });
  await panel.addInitScript(() =>
    localStorage.setItem("qa-panel-tour-done", "1"),
  );
  await panel.goto(`${app.baseURL}/#/runs/${seq}`);
  await panel
    .getByRole("heading", { name: new RegExp(`Прогон #${seq}`) })
    .waitFor();
  await panel.getByText(scenario.title, { exact: true }).first().waitFor();
  await panel.waitForTimeout(1200);
  await panel.screenshot({
    animations: "disabled",
    path: join(directory, "external-run-detail.png"),
  });
  await panel.goto(`${app.baseURL}/#/catalog`);
  await panel.getByRole("heading", { name: "Тесты проекта" }).waitFor();
  await panel.getByText(scenario.title, { exact: true }).first().waitFor();
  await panel.waitForTimeout(1200);
  await panel.screenshot({
    animations: "disabled",
    path: join(directory, "external-catalog.png"),
  });
  assert.deepEqual(
    panelErrors,
    [],
    "Panel must render without browser exceptions",
  );

  // This is explicitly a separate read-only view, not a screenshot from the test.
  // The run's authentic report and media have been copied into the output above.
  const preview = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const response = await preview.goto(targetURL, {
    waitUntil: "domcontentloaded",
  });
  assert.equal(response.status(), 200);
  await preview
    .getByRole("heading", { name: "Dynamic Controls", exact: true })
    .waitFor();
  await preview.locator("#checkbox-example input[type=checkbox]").waitFor();
  await preview.screenshot({
    animations: "disabled",
    path: join(directory, "external-target-preview.png"),
  });

  const summary = {
    schemaVersion: 1,
    mode: strictHealth ? "strict-browser-health" : "functional-only",
    capturedAt: new Date().toISOString(),
    target: {
      name: target.name,
      env: target.env,
      riskClass: target.riskClass,
      webUrl: target.webUrl,
      testedPage: targetURL,
    },
    upstreamPurpose:
      "Public automation-practice application; https://github.com/saucelabs/the-internet",
    execution: {
      engine:
        "QA Vibe control-plane API → real Playwright custom scenario runner",
      seq,
      status: run.status,
      stats: run.stats,
      scenarioTitle: scenario.title,
      scenarioStepCount: scenario.steps.length,
      namedStepEvents: namedSteps.length,
      totalStepEndEvents: events.filter((event) => event.type === "step-end")
        .length,
      testAttempts: testEnds.length,
      retryCount: Math.max(0, testEnds.length - 1),
      configuredMaxRetries: 1,
      durationMs: run.perTest[0].durationMs,
      browserProject: run.perTest[0].project,
      htmlReportAvailable: true,
      savedHtmlReport: `artifacts/run-${seq}/html-report/index.html`,
      chromiumVersion: browser.version(),
      attachmentKinds: run.perTest
        .flatMap((test) => test.attachments || [])
        .map((attachment) => attachment.kind),
      exactTargetSnapshotVerified: true,
      scenarioSnapshotVerified: true,
      syntheticHistory: false,
    },
    screenshots: [
      {
        file: "external-run-detail.png",
        provenance:
          "Actual QA Vibe run-detail page for the recorded external run",
      },
      {
        file: "external-catalog.png",
        provenance:
          "Actual QA Vibe catalog containing the scenario executed in that run",
      },
      {
        file: "external-target-preview.png",
        provenance:
          "Separate read-only browser view of the same real external target; not a runner screenshot",
      },
    ],
    consoleHealth: strictHealth
      ? "Strict global console/pageerror assertion included"
      : "Excluded from functional scope; see preserved strict-health scenario and its observed third-party Optimizely CORS failure",
    scope:
      "Async checkbox remove/restore, check/uncheck, input enable/fill/disable, reload reset, single window checks. Synthetic text stays in the isolated page; no form submission, authentication, uploads, payments or shared-data mutations.",
  };
  await writeFile(
    join(directory, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
  // Failed attempts still retain their real screenshots, report and evidence.
  assert.equal(
    run.status,
    "passed",
    `External run did not pass: ${JSON.stringify(run.perTest || run)}`,
  );
  assert.equal(run.stats.passed, 1);
  assert.equal(run.stats.failed, 0);
  assert.equal(namedSteps.length, scenario.steps.length);
  assert.equal(namedSteps.filter((event) => event.payload?.error).length, 0);
  assert.equal(
    testEnds.length,
    1,
    "Expected a first-attempt pass (runner permits one retry)",
  );
  console.log(
    `Evidence saved to ${directory}. Temporary QA Vibe database is removed on exit.`,
  );
} finally {
  await browser?.close();
  await app.stop();
}

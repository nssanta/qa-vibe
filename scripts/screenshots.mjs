import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { ROOT, startPlatform } from "./platform-harness.mjs";

const app = await startPlatform({
  port: Number(process.env.QA_DEMO_PORT || 8098),
  sampleHistory: true,
});
let browser;
try {
  const order = app.scenarios.find(
    (scenario) => scenario.title === "Order form and persistence",
  );
  const { seq } = await app.api("/runs", "POST", {
    env: "local",
    targetId: app.targetId,
    scenarios: [order.id],
  });
  let run;
  for (let attempt = 0; attempt < 120; attempt++) {
    run = (await app.api(`/runs/${seq}`)).run;
    if (!["queued", "running"].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (run?.status !== "passed")
    throw new Error(
      `Screenshot fixture run did not pass: ${JSON.stringify(run)}\n${app.logs()}`,
    );
  browser = await chromium.launch({
    headless: true,
    ...(process.env.QA_BROWSER_EXECUTABLE_PATH
      ? { executablePath: process.env.QA_BROWSER_EXECUTABLE_PATH }
      : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1050 },
    deviceScaleFactor: 1,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() =>
    localStorage.setItem("qa-panel-tour-done", "1"),
  );
  const directory = join(ROOT, "docs/screenshots");
  await mkdir(directory, { recursive: true });
  await page.goto(`${app.baseURL}/#/runs`);
  await page.getByRole("heading", { name: "Обзор качества" }).waitFor();
  await page.getByText("Atlas Store · Demo").first().waitFor();
  await page.waitForTimeout(600);
  await page.waitForTimeout(1200);
  await page.screenshot({
    animations: "disabled",
    path: join(directory, "dashboard.png"),
  });
  await page.goto(`${app.baseURL}/#/catalog`);
  await page.getByRole("heading", { name: "Тесты проекта" }).waitFor();
  await page.getByText("Homepage smoke", { exact: true }).first().waitFor();
  await page.waitForTimeout(1200);
  await page.screenshot({
    animations: "disabled",
    path: join(directory, "catalog.png"),
  });
  await page.goto(`${app.baseURL}/#/runs/${seq}`);
  await page
    .getByRole("heading", { name: new RegExp(`Прогон #${seq}`) })
    .waitFor();
  await page.getByText("Order form and persistence").first().waitFor();
  await page.waitForTimeout(1200);
  await page.screenshot({
    animations: "disabled",
    path: join(directory, "run-detail.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${app.baseURL}/#/runs`);
  await page.getByRole("heading", { name: "Обзор качества" }).waitFor();
  await page.waitForTimeout(1200);
  await page.screenshot({
    animations: "disabled",
    path: join(directory, "mobile.png"),
  });
  const targetPage = await browser.newPage({
    viewport: { width: 1200, height: 850 },
  });
  await targetPage.goto(app.fixtureURL);
  await targetPage.getByRole("heading", { name: "Atlas Store" }).waitFor();
  await targetPage.screenshot({
    animations: "disabled",
    path: join(directory, "atlas-store.png"),
  });
  await targetPage.close();
  if (errors.length)
    throw new Error(`Browser exceptions: ${errors.join("; ")}`);
  console.log(
    `Saved four real panel screenshots and a separate Atlas target preview. Run #${seq}: ${run.status}. Historical overview uses labeled synthetic sample data.`,
  );
} finally {
  await browser?.close();
  await app.stop();
}

import { expect, test, type APIRequestContext } from "@playwright/test";
import { createServer } from "node:http";
import { startPlatform } from "../../scripts/platform-harness.mjs";

const prefix = "/api/v1/qa";
async function json(
  request: APIRequestContext,
  path: string,
  method = "GET",
  data?: unknown,
) {
  const response = await request.fetch(`${prefix}${path}`, { method, data });
  const body = await response.json();
  expect(
    response.ok(),
    `${method} ${path}: ${JSON.stringify(body)}`,
  ).toBeTruthy();
  return body;
}
async function finished(request: APIRequestContext, seq: number) {
  let run: any;
  await expect
    .poll(
      async () => {
        run = (await json(request, `/runs/${seq}`)).run;
        return run.status;
      },
      { timeout: 90000, intervals: [500, 1000, 2000] },
    )
    .toMatch(/^(passed|failed|error|stopped)$/);
  return run;
}

test("real runner executes local browser steps and retains results, events and report", async ({
  request,
  page,
}) => {
  const { scenarios } = await json(request, "/custom-scenarios");
  const order = scenarios.find(
    (s: any) => s.title === "Order form and persistence",
  );
  const { seq } = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [order.id],
  });
  const run = await finished(request, seq);
  expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
    "passed",
  );
  expect(run.stats.passed).toBe(1);
  expect(run.snapshot.scenarios[0].id).toBe(order.id);
  const report = await request.get(
    `/artifacts/run-${seq}/html-report/index.html`,
  );
  expect(report.ok()).toBeTruthy();
  expect(report.headers()["content-type"]).toContain("text/html");
  const log = await json(request, `/runs/${seq}/log`);
  expect(
    log.events.some((event: any) => event.type === "step-end"),
  ).toBeTruthy();
  await page.goto(`/#/runs/${seq}`);
  await expect(
    page.getByText("Order form and persistence").first(),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Order form and persistence").first(),
  ).toBeVisible();
});

test("failure produces evidence, edited test can be retried successfully, old snapshot is immutable", async ({
  request,
}) => {
  const base = {
    title: "Intentional local failure",
    suites: ["custom"],
    envPolicy: { local: "full", prod: "skip" },
    steps: [
      { type: "open_page", path: "/" },
      {
        type: "expect_text",
        selector: "h1",
        contains: "not present",
        timeoutMs: 300,
      },
    ],
  };
  const { scenario } = await json(request, "/custom-scenarios", "POST", base);
  const first = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [scenario.id],
  });
  const failed = await finished(request, first.seq);
  expect(failed.status).toBe("failed");
  expect(failed.stats.failed).toBe(1);
  expect(
    failed.perTest[0].attachments.some((a: any) => a.kind === "screenshot"),
  ).toBeTruthy();
  await json(request, `/custom-scenarios/${scenario.id}`, "PUT", {
    ...base,
    title: "Repaired local check",
    steps: [
      { type: "open_page", path: "/" },
      { type: "expect_text", selector: "h1", contains: "Atlas Store" },
    ],
  });
  const second = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [scenario.id],
  });
  expect((await finished(request, second.seq)).status).toBe("passed");
  const historic = (await json(request, `/runs/${first.seq}`)).run;
  expect(historic.snapshot.scenarios[0].title).toBe(base.title);
  const diff = await json(
    request,
    `/runs/${second.seq}/diff?against=${first.seq}`,
  );
  expect(JSON.stringify(diff)).toContain("fixed");
});

test("project boundaries hide foreign scenarios and runs and survive switching back", async ({
  request,
}) => {
  const original = (await json(request, "/projects/active")).project;
  const before = await json(request, "/custom-scenarios");
  const { project } = await json(request, "/projects", "POST", {
    name: "Isolated QA workspace",
  });
  try {
    await json(request, `/projects/${project._id}/activate`, "POST");
    const isolated = await json(request, "/custom-scenarios");
    expect(isolated.scenarios).toHaveLength(0);
    expect((await json(request, "/runs")).runs).toHaveLength(0);
    const foreign = await request.get(
      `${prefix}/custom-scenarios/${before.scenarios[0].id}`,
    );
    expect(foreign.status()).toBe(404);
  } finally {
    await json(request, `/projects/${original._id}/activate`, "POST");
  }
  expect((await json(request, "/custom-scenarios")).scenarios.length).toBe(
    before.scenarios.length,
  );
});

test("all implemented panel sections render without runtime errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const route of [
    "runs",
    "catalog",
    "create",
    "projects",
    "accounts",
    "schedules",
    "analytics",
    "trends",
    "hitl",
    "gallery",
    "help",
    "llm",
  ]) {
    await page.goto(`/#/${route}`);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("main")).not.toBeEmpty();
  }
  expect(errors).toEqual([]);
});

test("project modal cancellation, Escape, repeated opening and persistence", async ({
  page,
}) => {
  await page.goto("/#/projects");
  await page.getByRole("button", { name: /Новый проект/ }).click();
  await page
    .getByPlaceholder("например, my-shop")
    .fill("Do not save this project");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Do not save this project")).toHaveCount(0);
  await page.getByRole("button", { name: /Новый проект/ }).click();
  await page
    .getByPlaceholder("например, my-shop")
    .fill("Browser-created project");
  await page
    .getByRole("button", { name: "Создать проект", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Browser-created project", { exact: true }).first(),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Browser-created project", { exact: true }).first(),
  ).toBeVisible();
});

test("invalid scenario and missing target fail clearly without queueing work", async ({
  request,
}) => {
  const invalid = await request.post(`${prefix}/custom-scenarios`, {
    data: { title: "", steps: [] },
  });
  expect(invalid.status()).toBe(400);
  const runs = (await json(request, "/runs")).runs.length;
  const missing = await request.post(`${prefix}/runs`, {
    data: { env: "missing-target", suite: "smoke" },
  });
  expect(missing.status()).toBeGreaterThanOrEqual(400);
  expect((await json(request, "/runs")).runs.length).toBe(runs);
});

test("mobile navigation opens, navigates, closes and avoids horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/runs");
  await expect(page.locator("main")).toBeVisible();
  const menu = page.getByRole("button", { name: /меню|навигац/i }).first();
  await expect(menu).toBeVisible();
  await menu.click();
  await page
    .getByRole("link", { name: /Проекты/ })
    .first()
    .click();
  await expect(page).toHaveURL(/projects/);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBeTruthy();
});

test("custom staging environment executes against its exact local target", async ({
  request,
}) => {
  const { project, target } = await json(request, "/projects/active");
  const staging = await json(
    request,
    `/projects/${project._id}/targets`,
    "POST",
    {
      name: "Preview deployment",
      env: "staging",
      riskClass: "safe",
      webUrl: target.webUrl,
      apiUrl: target.apiUrl,
    },
  );
  const { scenarios } = await json(request, "/custom-scenarios");
  const smoke = scenarios.find((s: any) => s.title === "Homepage smoke");
  const { seq } = await json(request, "/runs", "POST", {
    env: "staging",
    targetId: staging.target.id,
    scenarios: [smoke.id],
  });
  const run = await finished(request, seq);
  expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
    "passed",
  );
  expect(run.env).toBe("staging");
  expect(run.stats.passed).toBe(1);
  expect(run.executionContext.targetId).toBe(staging.target.id);
});

test("schedule and browser-profile lifecycle persists exact selection without firing", async ({
  request,
}) => {
  const { target } = await json(request, "/projects/active");
  const { scenarios } = await json(request, "/custom-scenarios");
  await json(request, "/browser-profiles", "POST", {
    name: "qa-mobile",
    title: "QA Mobile",
    engine: "chromium",
    viewport: { width: 390, height: 844 },
  });
  const created = await json(request, "/schedules", "POST", {
    name: "Paused smoke",
    cron: "0 0 1 1 *",
    env: "local",
    targetId: target.id,
    scenarios: [scenarios[0].id],
    browserProfile: "qa-mobile",
    enabled: false,
  });
  const id = created.schedule._id;
  expect(created.schedule.executionContext.targetId).toBe(target.id);
  const changed = await json(request, `/schedules/${id}`, "PUT", {
    name: "Renamed smoke",
  });
  expect(changed.schedule.scenarios).toEqual([scenarios[0].id]);
  expect(changed.schedule.browserState.viewport).toBe("390x844");
  expect(
    (await json(request, "/schedules")).schedules.some(
      (s: any) => s.name === "Renamed smoke",
    ),
  ).toBeTruthy();
  await json(request, `/schedules/${id}`, "DELETE");
  await json(request, "/browser-profiles/qa-mobile", "DELETE");
  expect(
    (await json(request, "/schedules")).schedules.some(
      (s: any) => s._id === id,
    ),
  ).toBeFalsy();
});

test("dashboard reports a failed request and recovers on retry", async ({
  page,
}) => {
  await page.route("**/api/v1/qa/runs?*", (route) => route.abort("failed"));
  await page.goto("/#/runs");
  await expect(page.getByRole("alert")).toContainText(
    "Control-plane недоступен",
  );
  await page.unroute("**/api/v1/qa/runs?*");
  await page.getByRole("button", { name: "Повторить запрос" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Журнал" })).toBeVisible();
});

test("demo refuses an occupied port without changing the existing application", async () => {
  const writes: string[] = [];
  const existing = createServer((request, response) => {
    if (request.method !== "GET")
      writes.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ ok: true, project: { _id: "existing-project" } }),
    );
  });
  await new Promise<void>((resolve) =>
    existing.listen(0, "127.0.0.1", resolve),
  );
  try {
    const address = existing.address();
    expect(address && typeof address !== "string").toBeTruthy();
    await expect(
      startPlatform({ port: (address as any).port }),
    ).rejects.toThrow(/EADDRINUSE|exited/);
    expect(writes).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => existing.close(() => resolve()));
  }
});

test("queued run executes captured steps even after its scenario is edited and archived", async ({
  request,
}) => {
  const input = {
    title: "Queue snapshot original",
    suites: ["custom"],
    envPolicy: { local: "full" },
    steps: [
      { type: "open_page", path: "/" },
      { type: "expect_text", selector: "h1", contains: "Atlas Store" },
    ],
  };
  const blocker = (
    await json(request, "/custom-scenarios", "POST", {
      ...input,
      title: "Queue blocker",
      steps: [
        { type: "open_page", path: "/" },
        { type: "wait", seconds: 6 },
      ],
    })
  ).scenario;
  const original = (await json(request, "/custom-scenarios", "POST", input))
    .scenario;
  const first = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [blocker.id],
  });
  await expect
    .poll(async () => (await json(request, `/runs/${first.seq}`)).run.status)
    .toBe("running");
  const queued = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [original.id],
  });
  expect((await json(request, `/runs/${queued.seq}`)).run.status).toBe(
    "queued",
  );
  await json(request, `/custom-scenarios/${original.id}`, "PUT", {
    ...input,
    title: "Changed after queue",
    steps: [
      { type: "open_page", path: "/" },
      {
        type: "expect_text",
        contains: "This must never be executed",
        timeoutMs: 300,
      },
    ],
  });
  await json(request, `/custom-scenarios/${original.id}`, "DELETE");
  expect((await finished(request, first.seq)).status).toBe("passed");
  const run = await finished(request, queued.seq);
  expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
    "passed",
  );
  expect(run.perTest[0].title).toContain("Queue snapshot original");
});

test("queued and running work can be stopped without orphaning the queue", async ({
  request,
}) => {
  const { scenario } = await json(request, "/custom-scenarios", "POST", {
    title: "Cancellable local wait",
    steps: [
      { type: "open_page", path: "/" },
      { type: "wait", seconds: 10 },
    ],
    envPolicy: { local: "full" },
  });
  const running = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [scenario.id],
  });
  await expect
    .poll(async () => (await json(request, `/runs/${running.seq}`)).run.status)
    .toBe("running");
  const queued = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [scenario.id],
  });
  expect(
    (await json(request, `/runs/${queued.seq}/stop`, "POST")).stopped,
  ).toBeTruthy();
  expect((await finished(request, queued.seq)).status).toBe("stopped");
  expect(
    (await json(request, `/runs/${running.seq}/stop`, "POST")).stopped,
  ).toBeTruthy();
  expect((await finished(request, running.seq)).status).toBe("stopped");
});

test("slow successful requests complete instead of being starved by polling", async ({
  page,
}) => {
  await page.route("**/api/v1/qa/runs?limit=50", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 7000));
    await route.fulfill({ response });
  });
  await page.goto("/#/runs");
  await expect
    .poll(() => page.locator(".dash-feed__item").count(), { timeout: 12000 })
    .toBeGreaterThan(0);
  await page.unroute("**/api/v1/qa/runs?limit=50");
});

test("live Chromium frames and keyboard input reach the real local browser", async ({
  request,
  baseURL,
}) => {
  const { scenario } = await json(request, "/custom-scenarios", "POST", {
    title: "Live operator input",
    envPolicy: { local: "full" },
    steps: [
      { type: "open_page", path: "/" },
      { type: "click", selector: "#name", name: "Focus the local form" },
      { type: "wait", seconds: 8 },
      {
        type: "expect_text",
        selector: "#result",
        contains: "Order ready for Live operator",
      },
    ],
  });
  const { seq } = await json(request, "/runs", "POST", {
    env: "local",
    scenarios: [scenario.id],
    live: true,
  });
  await expect
    .poll(
      async () =>
        (
          (await json(request, `/runs/${seq}`)).run.progress?.currentStep || ""
        ).toLowerCase(),
      { timeout: 30000 },
    )
    .toContain("wait");
  const abort = new AbortController();
  const stream = await fetch(`${baseURL}${prefix}/runs/${seq}/live`, {
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]),
  });
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const reader = stream.body!.getReader();
  let frames = "";
  try {
    while (!frames.includes("dataBase64")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      frames += new TextDecoder().decode(chunk.value);
    }
    expect(frames).toContain("dataBase64");
  } finally {
    abort.abort();
  }
  expect(
    (
      await json(request, `/runs/${seq}/input`, "POST", {
        type: "key",
        text: "Live operator",
      })
    ).ok,
  ).toBeTruthy();
  expect(
    (
      await json(request, `/runs/${seq}/input`, "POST", {
        type: "key",
        key: "Enter",
      })
    ).ok,
  ).toBeTruthy();
  const run = await finished(request, seq);
  expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
    "passed",
  );
  expect(
    (
      await json(request, `/runs/${seq}/input`, "POST", {
        type: "key",
        text: "late input",
      })
    ).ok,
  ).toBeFalsy();
  expect(
    await (await fetch(`${baseURL}${prefix}/runs/${seq}/live`)).text(),
  ).toContain("event: end");
});

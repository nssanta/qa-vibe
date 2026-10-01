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

test("Atlas versioned pack executes its real inventory against the local fixture", async ({
  request,
}) => {
  const { project } = await json(request, "/projects/active");
  const previousRefs = project.packRefs;
  const target = project.targets.find((entry: any) => entry.env === "local");
  expect(target).toBeTruthy();
  try {
    await json(request, `/projects/${project._id}`, "PUT", {
      packRefs: [
        { id: "generic-web", version: "1" },
        { id: "atlas-demo", version: "v1" },
      ],
    });
    const attached = (await json(request, "/projects/active")).project;
    expect(attached.packRefs).toEqual([
      { id: "generic-web", version: "1" },
      { id: "atlas-demo", version: "v1" },
    ]);
    const queued = await json(
      request,
      "/projects/active/test-packs/atlas-demo/runs",
      "POST",
      {
        version: "v1",
        env: "local",
        targetId: target.id,
        selection: { kind: "all" },
      },
    );
    const run = await finished(request, queued.seq);
    expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
      "passed",
    );
    expect(run.stats.passed).toBe(3);
    expect(run.stats.failed).toBe(0);
    expect(run.packSelection.packId).toBe("atlas-demo");
    expect(run.packSelection.packVersion).toBe("v1");
    expect(
      (
        await request.get(`/artifacts/run-${queued.seq}/html-report/index.html`)
      ).ok(),
    ).toBeTruthy();
    const unsupported = await request.post(
      `${prefix}/projects/active/test-packs/retired-pack/runs`,
      {
        data: {
          version: "v1",
          env: "local",
          targetId: target.id,
          selection: { kind: "all" },
        },
      },
    );
    expect([404, 422]).toContain(unsupported.status());
  } finally {
    await json(request, `/projects/${project._id}`, "PUT", {
      packRefs: previousRefs,
    });
  }
});

test("managed capture requires confirmation, persists selected state, isolates guests and cancels cleanly", async ({
  request,
}) => {
  const { project } = await json(request, "/projects/active");
  const target = project.targets.find((entry: any) => entry.env === "local");
  const email = "atlas-capture@example.test";
  await json(request, "/vault/accounts", "PUT", {
    env: "local",
    role: "user",
    email,
    label: "Atlas capture fixture",
  });
  const { capture } = await json(request, "/vault/session-captures", "POST", {
    env: "local",
    role: "user",
    email,
    targetId: target.id,
  });
  const frame = await request.get(
    `${prefix}/vault/session-captures/${capture.id}/frame`,
  );
  expect(frame.ok()).toBeTruthy();
  expect(frame.headers()["content-type"]).toContain("image/jpeg");
  expect((await frame.body()).length).toBeGreaterThan(1000);
  expect(
    (
      await request.post(
        `${prefix}/vault/session-captures/${capture.id}/save`,
        { data: {} },
      )
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post(
        `${prefix}/vault/session-captures/${capture.id}/save`,
        { data: { confirmed: true } },
      )
    ).status(),
  ).toBe(409);
  for (const input of [
    { type: "key", key: "Tab" },
    { type: "key", text: "Captured tester" },
    { type: "key", key: "Enter" },
  ]) {
    await json(
      request,
      `/vault/session-captures/${capture.id}/input`,
      "POST",
      input,
    );
  }
  const { project: otherProject } = await json(request, "/projects", "POST", {
    name: "Capture isolation workspace",
  });
  try {
    await json(request, `/projects/${otherProject._id}/activate`, "POST");
    expect(
      (
        await request.get(`${prefix}/vault/session-captures/${capture.id}`)
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.get(
          `${prefix}/vault/session-captures/${capture.id}/frame`,
        )
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.post(
          `${prefix}/vault/session-captures/${capture.id}/save`,
          { data: { confirmed: true } },
        )
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.delete(`${prefix}/vault/session-captures/${capture.id}`)
      ).status(),
    ).toBe(404);
    expect((await json(request, "/vault/sessions")).sessions).toHaveLength(0);
  } finally {
    await json(request, `/projects/${project._id}/activate`, "POST");
    await json(request, `/projects/${otherProject._id}`, "DELETE");
  }
  const saved = await json(
    request,
    `/vault/session-captures/${capture.id}/save`,
    "POST",
    {
      confirmed: true,
      name: "atlas-browser",
      label: "Local captured state",
      service: "web",
    },
  );
  expect(saved.sessionId).toBeTruthy();
  expect(saved.capture.status).toBe("saved");
  const { scenario } = await json(request, "/custom-scenarios", "POST", {
    title: "Replay explicitly selected browser state",
    envPolicy: { local: "full" },
    steps: [
      { type: "open_page", path: "/" },
      {
        type: "expect_text",
        selector: "#result",
        contains: "Order ready for Captured tester",
      },
    ],
  });
  const replay = await json(request, "/runs", "POST", {
    env: "local",
    targetId: target.id,
    scenarios: [scenario.id],
    accountId: email,
    role: "user",
    sessionName: "atlas-browser",
  });
  const replayed = await finished(request, replay.seq);
  expect(
    replayed.status,
    replayed.errorMessage || JSON.stringify(replayed.perTest),
  ).toBe("passed");
  const { scenario: guest } = await json(request, "/custom-scenarios", "POST", {
    title: "Guest cannot inherit captured state",
    envPolicy: { local: "full" },
    steps: [
      { type: "open_page", path: "/" },
      { type: "expect_text", selector: "#result", contains: "Ready to test" },
    ],
  });
  const guestRun = await json(request, "/runs", "POST", {
    env: "local",
    targetId: target.id,
    scenarios: [guest.id],
  });
  expect((await finished(request, guestRun.seq)).status).toBe("passed");
  const before = (await json(request, "/vault/sessions")).sessions.length;
  const { capture: cancelled } = await json(
    request,
    "/vault/session-captures",
    "POST",
    {
      env: "local",
      role: "user",
      email,
      targetId: target.id,
    },
  );
  await json(request, `/vault/session-captures/${cancelled.id}`, "DELETE");
  expect(
    (
      await request.post(
        `${prefix}/vault/session-captures/${cancelled.id}/input`,
        { data: { type: "key", text: "late" } },
      )
    ).status(),
  ).toBe(404);
  expect((await json(request, "/vault/sessions")).sessions).toHaveLength(
    before,
  );
});

test("closing session wizard while browser startup response is delayed cancels the late capture", async ({
  request,
  page,
}) => {
  const { project } = await json(request, "/projects/active");
  const target = project.targets.find((entry: any) => entry.env === "local");
  expect(target).toBeTruthy();
  const email = `atlas-delayed-${Date.now()}@example.test`;
  await json(request, "/vault/accounts", "PUT", {
    env: target.env,
    role: "user",
    email,
    label: "Delayed capture cancellation fixture",
  });
  const before = (await json(request, "/vault/sessions")).sessions.length;
  let captureId = "";
  let captureError = "";
  let releaseResponse!: () => void;
  const deliveryGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route(`**${prefix}/vault/session-captures`, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    try {
      const response = await route.fetch();
      const body = await response.json();
      if (!response.ok() || !body.capture?.id) {
        captureError = `Capture creation failed: ${response.status()} ${JSON.stringify(body)}`;
      } else {
        captureId = body.capture.id;
      }
      // The server has opened a real browser; the UI has not received its id yet.
      await deliveryGate;
      await route.fulfill({ response });
    } catch (error) {
      captureError = error instanceof Error ? error.message : String(error);
      await route.abort().catch(() => {});
    }
  });
  try {
    await page.addInitScript(() =>
      localStorage.setItem("qa-panel-tour-done", "1"),
    );
    await page.goto("/#/accounts");
    await page
      .getByRole("button", { name: "＋ Добавить сессию", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: "Новый — ввести вручную", exact: true })
      .click();
    await dialog.getByLabel("Окружение", { exact: true }).fill(target.env);
    await dialog.getByLabel("Email", { exact: true }).fill(email);
    await dialog
      .getByRole("button", { name: "Продолжить →", exact: true })
      .click();
    await dialog.getByRole("button", { name: /Войти в браузере/ }).click();
    await dialog
      .getByRole("combobox", { name: "Цель для управляемого входа" })
      .click();
    await page
      .getByRole("option", {
        name: `${target.name} · ${target.env} · ${new URL(target.webUrl).origin}`,
        exact: true,
      })
      .click();
    await dialog
      .getByRole("button", { name: "Открыть окно входа", exact: true })
      .click();
    await expect
      .poll(() => {
        if (captureError) throw new Error(captureError);
        return captureId;
      })
      .not.toBe("");
    expect(
      (
        await request.get(`${prefix}/vault/session-captures/${captureId}`)
      ).status(),
    ).toBe(200);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    releaseResponse();
    await expect
      .poll(async () =>
        (
          await request.get(`${prefix}/vault/session-captures/${captureId}`)
        ).status(),
      )
      .toBe(404);
    expect((await json(request, "/vault/sessions")).sessions).toHaveLength(
      before,
    );
  } finally {
    releaseResponse();
    await page.unrouteAll({ behavior: "wait" });
    if (captureId)
      await request.delete(`${prefix}/vault/session-captures/${captureId}`);
    await request.delete(`${prefix}/vault/accounts`, {
      data: { env: target.env, role: "user", email },
    });
  }
});

test("a retired pack can be explicitly repaired without deleting stored history", async () => {
  const app = await startPlatform({ port: 8099 });
  try {
    const stored = await app.db.collection("projects").findOne({});
    await app.db
      .collection("projects")
      .updateOne(
        { _id: stored!._id },
        { $set: { packRefs: [{ id: "retired-pack", version: "v0" }] } },
      );
    const before = await app.db.collection("custom_scenarios").countDocuments();
    const repaired = await app.api(`/projects/${app.projectId}`, "PUT", {
      packRefs: [{ id: "generic-web", version: "1" }],
    });
    expect(repaired.project.packRefs).toEqual([
      { id: "generic-web", version: "1" },
    ]);
    expect((await app.api("/projects/active")).project.packRefs).toEqual([
      { id: "generic-web", version: "1" },
    ]);
    expect(await app.db.collection("custom_scenarios").countDocuments()).toBe(
      before,
    );
    const queued = await app.api("/runs", "POST", {
      env: "local",
      targetId: app.targetId,
      scenarios: [app.scenarios[0].id],
    });
    await expect
      .poll(async () => (await app.api(`/runs/${queued.seq}`)).run.status, {
        timeout: 60000,
      })
      .toBe("passed");
  } finally {
    await app.stop();
  }
});

test("live imported pack preserves exact selection and emits real Chromium frames", async ({
  request,
  baseURL,
}) => {
  const { project } = await json(request, "/projects/active");
  const previousRefs = project.packRefs;
  const target = project.targets.find((entry: any) => entry.env === "local");
  try {
    await json(request, `/projects/${project._id}`, "PUT", {
      packRefs: [
        { id: "generic-web", version: "1" },
        { id: "atlas-demo", version: "v1" },
      ],
    });
    const { inventory } = await json(
      request,
      "/projects/active/test-packs/atlas-demo/inventory?version=v1",
    );
    const selected = inventory.tests[0];
    const { seq } = await json(
      request,
      "/projects/active/test-packs/atlas-demo/runs",
      "POST",
      {
        version: "v1",
        env: "local",
        targetId: target.id,
        selection: { kind: "test", testId: selected.id },
        live: true,
        browserState: {
          viewport: "900x700",
          locale: "en-US",
          userAgent: "Atlas QA fixture browser",
        },
      },
    );
    await expect
      .poll(async () => (await json(request, `/runs/${seq}`)).run.status, {
        timeout: 30000,
        intervals: [25, 50, 100],
      })
      .toBe("running");
    const abort = new AbortController();
    const stream = await fetch(`${baseURL}${prefix}/runs/${seq}/live`, {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]),
    });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body!.getReader();
    let frames = "";
    try {
      while (!frames.includes("dataBase64")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        frames += new TextDecoder().decode(chunk.value);
        if (frames.includes("event: end")) break;
      }
      expect(frames).toContain("dataBase64");
    } finally {
      abort.abort();
    }
    const run = await finished(request, seq);
    expect(run.status, run.errorMessage || JSON.stringify(run.perTest)).toBe(
      "passed",
    );
    expect(run.stats.passed).toBe(1);
    expect(run.packSelection.selection).toEqual({
      kind: "test",
      testId: selected.id,
    });
  } finally {
    await json(request, `/projects/${project._id}`, "PUT", {
      packRefs: previousRefs,
    });
  }
});

test("project pack editor cancels drafts and persists explicit attach and removal", async ({
  request,
  page,
}) => {
  const { project } = await json(request, "/projects/active");
  const before = project.packRefs;
  await page.addInitScript(() =>
    localStorage.setItem("qa-panel-tour-done", "1"),
  );
  await page.goto("/#/projects");
  const region = page.getByRole("region", {
    name: `Пакеты проекта ${project.name}`,
    exact: true,
  });
  const chooseAtlas = async () => {
    await region
      .getByRole("combobox", {
        name: `Пакет для проекта ${project.name}`,
        exact: true,
      })
      .click();
    await page
      .getByRole("option", { name: /Atlas Store local demo.*atlas-demo@v1/ })
      .click();
    await region
      .getByRole("button", { name: "Добавить пакет", exact: true })
      .click();
  };
  try {
    await region
      .getByRole("button", { name: "Изменить пакеты", exact: true })
      .click();
    await chooseAtlas();
    await region.getByRole("button", { name: "Отмена", exact: true }).click();
    expect((await json(request, "/projects/active")).project.packRefs).toEqual(
      before,
    );
    await region
      .getByRole("button", { name: "Изменить пакеты", exact: true })
      .click();
    await chooseAtlas();
    await region
      .getByRole("button", { name: "Сохранить пакеты", exact: true })
      .click();
    await expect
      .poll(
        async () => (await json(request, "/projects/active")).project.packRefs,
      )
      .toEqual([...before, { id: "atlas-demo", version: "v1" }]);
    await page.reload();
    await expect(
      region.getByText("atlas-demo@v1", { exact: true }),
    ).toBeVisible();
    await region
      .getByRole("button", { name: "Изменить пакеты", exact: true })
      .click();
    await region
      .getByRole("button", { name: "Убрать atlas-demo@v1", exact: true })
      .click();
    await region
      .getByRole("button", { name: "Сохранить пакеты", exact: true })
      .click();
    await expect
      .poll(
        async () => (await json(request, "/projects/active")).project.packRefs,
      )
      .toEqual(before);
  } finally {
    await json(request, `/projects/${project._id}`, "PUT", {
      packRefs: before,
    });
  }
});

test("saving a captured session cannot be dismissed as a cancellation while the response is pending", async ({
  request,
  page,
}) => {
  const { project } = await json(request, "/projects/active");
  const target = project.targets.find((entry: any) => entry.env === "local");
  const email = "atlas-save-boundary@example.test";
  await json(request, "/vault/accounts", "PUT", {
    env: target.env,
    role: "user",
    email,
  });
  let releaseSave!: () => void;
  let saveArrived!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  const arrival = new Promise<void>((resolve) => {
    saveArrived = resolve;
  });
  let captureId = "";
  try {
    await page.addInitScript(() =>
      localStorage.setItem("qa-panel-tour-done", "1"),
    );
    await page.goto("/#/accounts");
    await page
      .getByRole("button", { name: "＋ Добавить сессию", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: "Новый — ввести вручную", exact: true })
      .click();
    await dialog.getByLabel("Окружение", { exact: true }).fill(target.env);
    await dialog.getByLabel("Email", { exact: true }).fill(email);
    await dialog
      .getByRole("button", { name: "Продолжить →", exact: true })
      .click();
    await dialog.getByRole("button", { name: /Войти в браузере/ }).click();
    await dialog
      .getByRole("combobox", { name: "Цель для управляемого входа" })
      .click();
    await page
      .getByRole("option", {
        name: `${target.name} · ${target.env} · ${new URL(target.webUrl).origin}`,
        exact: true,
      })
      .click();
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/vault/session-captures"),
    );
    await dialog
      .getByRole("button", { name: "Открыть окно входа", exact: true })
      .click();
    captureId = (await (await created).json()).capture.id;
    for (const input of [
      { type: "key", key: "Tab" },
      { type: "key", text: "Saving fixture" },
      { type: "key", key: "Enter" },
    ]) {
      await json(
        request,
        `/vault/session-captures/${captureId}/input`,
        "POST",
        input,
      );
    }
    await dialog
      .getByLabel("Имя сессии", { exact: true })
      .fill("save-boundary");
    await page.route(
      `**${prefix}/vault/session-captures/${captureId}/save`,
      async (route) => {
        const response = await route.fetch();
        saveArrived();
        await gate;
        await route.fulfill({ response });
      },
    );
    await dialog
      .getByRole("button", {
        name: "Я закончил вход — сохранить сессию",
        exact: true,
      })
      .click();
    await arrival;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", {
        name: "Отменить без сохранения",
        exact: true,
      }),
    ).toBeDisabled();
    releaseSave();
    await expect(dialog).toBeHidden();
    expect(
      (await json(request, "/vault/sessions")).sessions.some(
        (session: any) =>
          session.email === email && session.name === "save-boundary",
      ),
    ).toBe(true);
  } finally {
    releaseSave?.();
    await page.unrouteAll({ behavior: "wait" });
    if (captureId)
      await request.delete(`${prefix}/vault/session-captures/${captureId}`);
    await request.delete(`${prefix}/vault/accounts`, {
      data: { env: target.env, role: "user", email },
    });
  }
});

test("deleted managed captures permit Close, Escape and Back without trapping the wizard", async ({
  request,
  page,
}) => {
  const { project } = await json(request, "/projects/active");
  const target = project.targets.find((entry: any) => entry.env === "local");
  expect(target).toBeTruthy();
  const email = `atlas-expired-${Date.now()}@example.test`;
  await json(request, "/vault/accounts", "PUT", {
    env: target.env,
    role: "user",
    email,
  });
  let captureId = "";
  try {
    await page.addInitScript(() =>
      localStorage.setItem("qa-panel-tour-done", "1"),
    );
    for (const dismissal of ["close", "escape", "back"] as const) {
      await page.goto("/#/accounts");
      await page
        .getByRole("button", { name: "＋ Добавить сессию", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByRole("button", { name: "Новый — ввести вручную", exact: true })
        .click();
      await dialog.getByLabel("Окружение", { exact: true }).fill(target.env);
      await dialog.getByLabel("Email", { exact: true }).fill(email);
      await dialog
        .getByRole("button", { name: "Продолжить →", exact: true })
        .click();
      await dialog.getByRole("button", { name: /Войти в браузере/ }).click();
      await dialog
        .getByRole("combobox", { name: "Цель для управляемого входа" })
        .click();
      await page
        .getByRole("option", {
          name: `${target.name} · ${target.env} · ${new URL(target.webUrl).origin}`,
          exact: true,
        })
        .click();
      const created = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/vault/session-captures"),
      );
      await dialog
        .getByRole("button", { name: "Открыть окно входа", exact: true })
        .click();
      captureId = (await (await created).json()).capture.id;
      await expect(
        dialog.getByRole("button", {
          name: "Я закончил вход — сохранить сессию",
          exact: true,
        }),
      ).toBeVisible();
      // Remove a real server-side browser after the UI has received its ID.
      await json(request, `/vault/session-captures/${captureId}`, "DELETE");
      expect(
        (
          await request.get(`${prefix}/vault/session-captures/${captureId}`)
        ).status(),
      ).toBe(404);
      if (dismissal === "escape") {
        await page.keyboard.press("Escape");
      } else if (dismissal === "back") {
        await dialog
          .getByRole("button", {
            name: "← назад к выбору способа",
            exact: true,
          })
          .click();
        await expect(
          dialog.getByRole("button", { name: /Импорт cookie/ }),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "Отмена", exact: true })
          .click();
      } else {
        await dialog
          .getByRole("button", { name: "Закрыть", exact: true })
          .click();
      }
      await expect(dialog).toHaveCount(0);
      captureId = "";
    }
    expect(
      (await json(request, "/vault/sessions")).sessions.filter(
        (session: any) => session.email === email,
      ),
    ).toHaveLength(0);
  } finally {
    if (captureId)
      await request.delete(`${prefix}/vault/session-captures/${captureId}`);
    await request.delete(`${prefix}/vault/accounts`, {
      data: { env: target.env, role: "user", email },
    });
  }
});

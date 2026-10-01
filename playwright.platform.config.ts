import { defineConfig } from "@playwright/test";

// Deliberately separate from packages/e2e: this suite tests QA Vibe itself.
export default defineConfig({
  testDir: "./tests/platform",
  fullyParallel: false,
  workers: 1,
  timeout: 120000,
  expect: { timeout: 10000 },
  reporter: [
    ["list"],
    ["html", { outputFolder: "platform-report", open: "never" }],
  ],
  outputDir: "platform-results",
  use: {
    baseURL: "http://127.0.0.1:8097",
    browserName: "chromium",
    launchOptions: process.env.QA_BROWSER_EXECUTABLE_PATH
      ? { executablePath: process.env.QA_BROWSER_EXECUTABLE_PATH }
      : {},
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node scripts/demo.mjs --empty-history",
    env: { QA_DEMO_PORT: "8097" },
    url: "http://127.0.0.1:8097/health",
    timeout: 180000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15000 },
  },
});

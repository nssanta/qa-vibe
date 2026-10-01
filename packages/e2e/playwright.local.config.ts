import { defineConfig, devices } from "@playwright/test";
import { browserLaunchOptions } from "./src/browserLaunch";
import { LOCAL_FIXTURE_URL } from "./src/env";

// The fixture-only suite uses uploads/JS against synthetic pages.
process.env.QA_LOAD_ENV = "0";
process.env.QA_ENV = "local";
process.env.E2E_BASE_URL = LOCAL_FIXTURE_URL;
process.env.QA_ALLOW_DESTRUCTIVE = "1";
process.env.QA_ALLOW_CREDIT_SPEND = "1";

/** Self-contained synthetic browser checks; never consumes saved credentials. */
export default defineConfig({
  testDir: "./tests",
  testMatch: ["**/atlas/*.spec.ts", "**/browser/*.spec.ts"],
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [["list"]],
  webServer: {
    command: "node fixtures/server.mjs",
    url: LOCAL_FIXTURE_URL,
    reuseExistingServer: false,
    timeout: 15_000,
  },
  use: {
    launchOptions: browserLaunchOptions(),
    baseURL: LOCAL_FIXTURE_URL,
    storageState: { cookies: [], origins: [] },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [{ name: "local-chromium", use: { ...devices["Desktop Chrome"] } }],
});

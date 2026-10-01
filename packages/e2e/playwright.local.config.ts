import { defineConfig, devices } from "@playwright/test";
import { browserLaunchOptions } from "./src/browserLaunch";

// Minimal config for the shared-chat search E2E against the LOCAL dev stack.
// No globalSetup: the spec bootstraps its own two users through the gateway.
// The web dev server (maracuya_web `pnpm dev`) must be running on :3000 pointed
// at the local gateway (VITE_API_BASE_URL=/gateway/api/v1,
// VITE_API_PROXY_TARGET=http://127.0.0.1:8000).
export default defineConfig({
  testDir: "./tests-local",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    launchOptions: browserLaunchOptions(),
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "local-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});

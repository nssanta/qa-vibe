import {
  defineConfig,
  devices,
  type Project,
  type PlaywrightTestOptions,
  type PlaywrightWorkerOptions,
} from "@playwright/test";
import { urls, flags, timeouts } from "./src/config";
import { LOCAL_FIXTURE_URL } from "./src/env";
import { browserLaunchOptions } from "./src/browserLaunch";
import { customAuthMode, customStorageState } from "./src/customSession";
import { runtimeBrowserUse } from "./src/runtimeConfig";

type BrowserProject = Project<PlaywrightTestOptions, PlaywrightWorkerOptions>;
const customOnly = process.env.QA_CUSTOM_ONLY === "1";
const mode = customAuthMode();
const baseUse = runtimeBrowserUse();
const primaryEngine =
  baseUse.browserName ?? baseUse.defaultBrowserType ?? "chromium";
const projects: BrowserProject[] = [
  {
    name: mode === "login" ? "custom-auth" : "custom-guest",
    testDir: "./tests/web/custom",
    testMatch: "custom-scenarios.spec.ts",
    use: { ...baseUse, baseURL: urls.web, storageState: customStorageState() },
  },
];
if (!customOnly) {
  projects.unshift({
    name: "atlas",
    testDir: "./tests/atlas",
    use: {
      ...baseUse,
      baseURL: urls.web,
      storageState: baseUse.storageState,
    },
  });
  const extraDevices: Record<string, string> = {
    firefox: "Desktop Firefox",
    webkit: "Desktop Safari",
    "mobile-chrome": "Pixel 7",
    "mobile-safari": "iPhone 14",
  };
  const raw = process.env.QA_PLATFORMS?.trim() || "";
  const extras =
    raw === "all"
      ? Object.keys(extraDevices)
      : raw
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean);
  for (const name of new Set(extras)) {
    const extra = extraDevices[name];
    if (!extra) throw new Error(`Unknown QA_PLATFORMS entry: ${name}`);
    projects.push({
      name: `atlas-${name}`,
      testDir: "./tests/atlas",
      use: {
        ...runtimeBrowserUse({
          ...process.env,
          QA_DEVICE: extra,
          QA_BROWSER_ENGINE: devices[extra]!.defaultBrowserType,
          QA_BROWSER_CHANNEL: "",
        }),
        baseURL: urls.web,
        storageState: baseUse.storageState,
      },
    });
  }
}
export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: flags.ci,
  retries: flags.ci ? 2 : 0,
  workers: flags.ci ? 2 : undefined,
  timeout: timeouts.test,
  expect: { timeout: timeouts.expect },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    launchOptions: browserLaunchOptions(),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "on",
    actionTimeout: timeouts.action,
    navigationTimeout: timeouts.navigation,
    locale: "en-US",
    timezoneId: "UTC",
  },
  ...(!customOnly && urls.web === LOCAL_FIXTURE_URL
    ? {
        webServer: {
          command: "node fixtures/server.mjs",
          url: LOCAL_FIXTURE_URL,
          reuseExistingServer: false,
          timeout: 15_000,
        },
      }
    : {}),
  grepInvert:
    process.env.QA_INCLUDE_QUARANTINE === "1" ? undefined : /@quarantine/,
  projects: projects.map((project) => ({
    ...project,
    use: {
      ...project.use,
      launchOptions:
        (project.use?.browserName ??
          project.use?.defaultBrowserType ??
          "chromium") === primaryEngine
          ? browserLaunchOptions()
          : {},
    },
  })),
});

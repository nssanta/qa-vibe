import { defineConfig } from "@playwright/test";
import { runtimeBrowserUse, runtimeTimeouts } from "@qa/e2e/runtime-config";

// The runner supplies the explicitly selected target. Collection needs no server.
if (
  !(process.env.E2E_BASE_URL || process.env.WEB_URL)?.trim() &&
  process.env.QA_LIST_ONLY !== "1"
) {
  throw new Error(
    "E2E_BASE_URL or WEB_URL is required for the Atlas demo pack",
  );
}
const timeouts = runtimeTimeouts();
export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  retries: 0,
  reporter: "list",
  timeout: timeouts.test,
  expect: { timeout: timeouts.expect },
  use: runtimeBrowserUse(),
  projects: [{ name: "atlas" }],
});

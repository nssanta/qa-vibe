import type { LaunchOptions } from "@playwright/test";

/** Use an installed browser explicitly; otherwise keep Playwright's bundled one. */
export function browserLaunchOptions(
  env: Record<string, string | undefined> = process.env,
): LaunchOptions {
  const executablePath = (env.QA_BROWSER_EXECUTABLE_PATH ?? "").trim();
  return executablePath ? { executablePath } : {};
}

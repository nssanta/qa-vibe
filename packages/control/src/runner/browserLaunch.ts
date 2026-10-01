/** Optional operator-selected Chromium binary for offline/managed installations. */
export function chromiumLaunchOptions(env: NodeJS.ProcessEnv = process.env) {
  const executablePath = env.QA_BROWSER_EXECUTABLE_PATH?.trim();
  return { headless: true, ...(executablePath ? { executablePath } : {}) };
}

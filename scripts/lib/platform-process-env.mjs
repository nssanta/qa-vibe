const PROCESS_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "SystemRoot",
  "COMSPEC",
  "PLAYWRIGHT_BROWSERS_PATH",
  "QA_BROWSER_EXECUTABLE_PATH",
];
const PROXY_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
];

/** Keep application credentials out; external examples may retain existing proxy routing. */
export function platformProcessEnv(
  source = process.env,
  { inheritProxy = false } = {},
) {
  const keys = inheritProxy ? [...PROCESS_KEYS, ...PROXY_KEYS] : PROCESS_KEYS;
  return Object.fromEntries(
    keys
      .filter((key) => source[key] !== undefined)
      .map((key) => [key, source[key]]),
  );
}

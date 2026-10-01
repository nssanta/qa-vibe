import {
  devices,
  type PlaywrightTestOptions,
  type PlaywrightWorkerOptions,
  type Project,
} from "@playwright/test";
import { browserLaunchOptions } from "./browserLaunch";
import { resolveProfile, type EnvVars } from "./env";

export type RuntimeBrowserUse = NonNullable<
  Project<PlaywrightTestOptions, PlaywrightWorkerOptions>["use"]
>;

/**
 * Shared by built-in and source-pack configs. Pure: no dotenv, browser launch,
 * file reads or session discovery. The caller supplies one selected snapshot.
 */
export function runtimeBrowserUse(
  env: EnvVars = process.env,
): RuntimeBrowserUse {
  const deviceName = env.QA_DEVICE?.trim() || "Desktop Chrome";
  const device = (
    devices as Record<string, (typeof devices)["Desktop Chrome"] | undefined>
  )[deviceName];
  if (!device) throw new Error(`Unknown QA_DEVICE: ${deviceName}`);
  const rawEngine =
    env.QA_BROWSER_ENGINE?.trim() || device.defaultBrowserType || "chromium";
  if (!["chromium", "firefox", "webkit"].includes(rawEngine))
    throw new Error(`Unknown QA_BROWSER_ENGINE: ${rawEngine}`);
  const browserName = rawEngine as "chromium" | "firefox" | "webkit";
  const channel = env.QA_BROWSER_CHANNEL?.trim();
  if (channel && browserName !== "chromium")
    throw new Error("QA_BROWSER_CHANNEL is only supported with Chromium");
  const rawViewport = env.QA_BROWSER_VIEWPORT?.trim();
  const match = rawViewport ? /^(\d+)x(\d+)$/.exec(rawViewport) : null;
  if (rawViewport && (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0))
    throw new Error("QA_BROWSER_VIEWPORT must be positive WIDTHxHEIGHT");
  const storageState = env.QA_AUTH_STORAGE_STATE?.trim();
  return {
    ...device,
    browserName,
    ...(channel ? { channel } : {}),
    baseURL: resolveProfile(env).urls.web,
    storageState: storageState || { cookies: [], origins: [] },
    launchOptions: browserLaunchOptions(env),
    locale: env.QA_BROWSER_LOCALE?.trim() || "en-US",
    timezoneId: env.QA_BROWSER_TIMEZONE?.trim() || "UTC",
    ...(env.QA_BROWSER_USER_AGENT?.trim()
      ? { userAgent: env.QA_BROWSER_USER_AGENT.trim() }
      : {}),
    ...(match
      ? { viewport: { width: Number(match[1]), height: Number(match[2]) } }
      : {}),
    ...(env.QA_BROWSER_NETWORK?.trim() === "offline" ? { offline: true } : {}),
    actionTimeout: runtimeTimeouts(env).action,
    navigationTimeout: runtimeTimeouts(env).navigation,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "on",
  };
}

/** Shared timeout defaults; per-run overrides are validated without IO. */
export function runtimeTimeouts(env: EnvVars = process.env) {
  function timeout(name: string, fallback: number): number {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  return {
    test: timeout("QA_TIMEOUT_TEST", 90_000),
    action: timeout("QA_TIMEOUT_ACTION", 15_000),
    navigation: timeout("QA_TIMEOUT_NAV", 30_000),
    expect: timeout("QA_TIMEOUT_EXPECT", 10_000),
    element: timeout("QA_TIMEOUT_ELEMENT", 15_000),
    download: timeout("QA_TIMEOUT_DOWNLOAD", 20_000),
    eval: timeout("QA_TIMEOUT_EVAL", 15_000),
  } as const;
}

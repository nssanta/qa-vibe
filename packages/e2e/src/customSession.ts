import type { BrowserContextOptions } from "@playwright/test";

type EnvVars = Record<string, string | undefined>;

/** Generic runs use only the snapshot selected for this run, never an ambient saved session. */
export function customStorageState(
  env: EnvVars = process.env,
): NonNullable<BrowserContextOptions["storageState"]> {
  const mode = customAuthMode(env);
  const path = (env.QA_CUSTOM_STORAGE_STATE ?? "").trim();
  return mode === "login" ? path : { cookies: [], origins: [] };
}

/** The runner owns session identity; snapshot filenames are not an auth signal. */
export function customAuthMode(env: EnvVars = process.env): "login" | "guest" {
  const explicit = (env.QA_CUSTOM_AUTH_MODE ?? "").trim();
  if (explicit === "guest") return "guest";
  const path = (env.QA_CUSTOM_STORAGE_STATE ?? "").trim();
  if (explicit === "login") {
    if (!path)
      throw new Error(
        "QA_CUSTOM_AUTH_MODE=login требует QA_CUSTOM_STORAGE_STATE",
      );
    return "login";
  }
  if (explicit) {
    throw new Error("QA_CUSTOM_AUTH_MODE должен быть guest или login");
  }
  return path ? "login" : "guest";
}

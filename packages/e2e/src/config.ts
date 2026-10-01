import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveProfile } from "./env";
import { runtimeTimeouts } from "./runtimeConfig";

export const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (process.env.QA_LOAD_ENV !== "0")
  loadEnv({ path: resolve(rootDir, ".env") });

export function env(name: string, fallback: string): string {
  return process.env[name] || fallback;
}
export const profile = resolveProfile(process.env);
export const urls = profile.urls;
export const timeouts = runtimeTimeouts();
export const flags = { ci: !!process.env.CI } as const;
export const authDir = resolve(
  rootDir,
  process.env.QA_AUTH_DIR?.trim() || ".auth",
);
/** Capture destination only. Runners never silently inherit this file. */
export const captureStatePath = resolve(authDir, "session.json");

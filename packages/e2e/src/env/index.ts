import {
  builtinProfile,
  ENV_NAMES,
  type EnvName,
  type EnvProfile,
} from "./profiles";
export type EnvVars = Record<string, string | undefined>;

/** Resolve a selected target without reading credentials or inferring auth. */
export function resolveProfile(env: EnvVars = process.env): EnvProfile {
  const name = env.QA_ENV || "local";
  if (!(ENV_NAMES as readonly string[]).includes(name)) {
    throw new Error(
      `Unknown QA_ENV='${name}'. Expected ${ENV_NAMES.join(", ")}.`,
    );
  }
  const profile = builtinProfile(name as EnvName);
  const target = (env.E2E_BASE_URL || env.WEB_URL || profile.urls.web).trim();
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error("E2E_BASE_URL/WEB_URL must be an absolute HTTP(S) URL");
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(
      "E2E_BASE_URL/WEB_URL must use HTTP(S) without embedded credentials",
    );
  }
  profile.urls.web = target;
  profile.safety.allowCreditSpend = env.QA_ALLOW_CREDIT_SPEND === "1";
  profile.safety.allowDestructive = env.QA_ALLOW_DESTRUCTIVE === "1";
  return profile;
}
export type { EnvName, EnvProfile, EnvUrls, EnvSafety } from "./profiles";
export { ENV_NAMES, LOCAL_FIXTURE_URL, builtinProfile } from "./profiles";

import type { EnvName, EnvProfile } from "./profiles";
import type { Step } from "@qa/catalog";

/** Only explicit loopback names are treated as local; this is not a DNS sandbox. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/** Unknown remote targets get the strict production policy regardless of label. */
export function targetsProduction(
  profile: Pick<EnvProfile, "name" | "urls">,
): boolean {
  if (profile.name === "prod") return true;
  try {
    return !isLoopbackHost(new URL(profile.urls.web).hostname);
  } catch {
    return true;
  }
}

interface ScenarioSafety {
  envPolicy: Partial<Record<EnvName, "full" | "safe" | "skip">>;
  destructive: boolean;
  requires: readonly string[];
}

/** Apply policy at registration, before suite setup/cleanup hooks execute. */
export function scenarioSkipReason(
  scenario: ScenarioSafety,
  profile: EnvProfile,
): string | undefined {
  const policyEnv = targetsProduction(profile) ? "prod" : profile.name;
  if (scenario.envPolicy[policyEnv] === "skip")
    return `Scenario excluded by envPolicy for ${policyEnv}`;
  if (scenario.destructive && !profile.safety.allowDestructive)
    return "Scenario requires QA_ALLOW_DESTRUCTIVE=1";
  if (
    scenario.requires.some((cap) => ["llm", "credit-spend"].includes(cap)) &&
    !profile.safety.allowCreditSpend
  )
    return "Scenario requires QA_ALLOW_CREDIT_SPEND=1";
  return undefined;
}

/**
 * Explicit upload/JS gates are defense in depth, not an effect sandbox.
 * Generic clicks, navigation and user-authored JS still require trusted scenarios.
 */
export function assertStepAllowed(
  type: Step["type"],
  profile: EnvProfile,
): void {
  if (type === "eval_js" && !profile.safety.allowCreditSpend)
    throw new Error(`Step '${type}' requires QA_ALLOW_CREDIT_SPEND=1`);
  if (
    (type === "upload_asset" || type === "eval_js") &&
    !profile.safety.allowDestructive
  )
    throw new Error(`Step '${type}' requires QA_ALLOW_DESTRUCTIVE=1`);
}

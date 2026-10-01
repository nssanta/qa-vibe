import type { EnvVars } from "./index";
import type { EnvName, EnvProfile } from "./profiles";
import type { Step } from "@qa/catalog";

/** A dev/local label must not grant production writes through URL overrides. */
export function targetsProduction(
  profile: Pick<EnvProfile, "name" | "urls">,
): boolean {
  return (
    profile.name === "prod" ||
    Object.values(profile.urls).some((url) => {
      try {
        const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
        return host === "maracuya.ru" || host.endsWith(".maracuya.ru");
      } catch {
        return false;
      }
    })
  );
}

/** Legacy chat opt-in never overrides the profile's spending safety switch. */
export function isChatAllowed(profile: EnvProfile, env: EnvVars): boolean {
  return (
    profile.safety.allowCreditSpend &&
    (env.E2E_ALLOW_CHAT === "1" || profile.capabilities.includes("chat-spend"))
  );
}

/** Seeding mutates accounts/subscriptions even before the first test runs. */
export function isSeedingAllowed(profile: EnvProfile): boolean {
  return (
    profile.safety.allowDestructive &&
    profile.capabilities.includes("internal-seeding")
  );
}

interface ScenarioSafety {
  envPolicy: Partial<Record<EnvName, "full" | "safe" | "skip">>;
  destructive: boolean;
  requires: readonly string[];
}

/** Pure policy check used at registration, before suite setup/cleanup hooks. */
export function scenarioSkipReason(
  scenario: ScenarioSafety,
  profile: EnvProfile,
): string | undefined {
  const policyEnv = targetsProduction(profile) ? "prod" : profile.name;
  if (scenario.envPolicy[policyEnv] === "skip") {
    return `сценарий запрещён envPolicy для ${policyEnv}`;
  }
  if (scenario.destructive && !profile.safety.allowDestructive) {
    return "деструктивный сценарий — требуется QA_ALLOW_DESTRUCTIVE=1";
  }
  if (
    scenario.requires.some((cap) =>
      ["chat", "chat-spend", "llm", "credit-topup"].includes(cap),
    ) &&
    !profile.safety.allowCreditSpend
  ) {
    return "ресурсозатратный сценарий — требуется QA_ALLOW_CREDIT_SPEND=1";
  }
  return undefined;
}

const SPENDING_STEPS: readonly Step["type"][] = [
  "chat_ask",
  "regenerate",
  "reply_message",
];
const DESTRUCTIVE_STEPS: readonly Step["type"][] = [
  "rename_chat",
  "delete_chat",
  "delete_message",
  "create_agent",
  "delete_agent",
  "upload_file",
  "upload_asset",
];

/**
 * Custom scenarios do not use annotateScenario, so known DSL actions need
 * their own guard before touching the page. Arbitrary JS requires both
 * switches; this is an opt-in gate, not a sandbox for JS or generic clicks.
 */
export function assertStepAllowed(
  type: Step["type"],
  profile: EnvProfile,
): void {
  if (
    (SPENDING_STEPS.includes(type) || type === "eval_js") &&
    !profile.safety.allowCreditSpend
  ) {
    throw new Error(`шаг '${type}' требует QA_ALLOW_CREDIT_SPEND=1`);
  }
  if (
    (DESTRUCTIVE_STEPS.includes(type) || type === "eval_js") &&
    !profile.safety.allowDestructive
  ) {
    throw new Error(`шаг '${type}' требует QA_ALLOW_DESTRUCTIVE=1`);
  }
}

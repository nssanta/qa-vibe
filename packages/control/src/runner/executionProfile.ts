import type { RunDoc } from "../store/types.js";
import { targetRiskClass } from "../store/projects.js";

/**
 * Project environment labels are arbitrary, but the E2E engine has three
 * built-in runtime profiles. Preserve the original run.env in storage and
 * choose only a supported profile here. Exact snapshot URLs override profile
 * URLs separately; a live target can never inherit dev/local safety defaults.
 */
export function executionProfile(
  run: Pick<RunDoc, "env" | "executionContext">,
): "local" | "dev" | "prod" {
  if (
    run.executionContext &&
    targetRiskClass(run.executionContext.target) === "live"
  )
    return "prod";
  if (run.env === "local" || run.env === "dev" || run.env === "prod")
    return run.env;
  if (run.executionContext) return "local";
  throw new Error(`Окружение ${run.env} требует точного target snapshot`);
}

import {
  CustomScenarioFileEntrySchema,
  type CustomScenarioFileEntry,
} from "@qa/catalog";
import type { Store } from "../store/mongo.js";
import type { RunDoc } from "../store/types.js";
import { runProjectScopeFilter } from "../analytics/prevRun.js";

/** Run exactly the validated scenario content captured when the run was queued. */
export async function resolveRunCustomScenarios(
  store: Store,
  run: RunDoc,
  ids: readonly string[],
): Promise<CustomScenarioFileEntry[]> {
  if (run.snapshot) {
    return [...new Set(ids)].map((id) => {
      const matches = run.snapshot!.scenarios.filter(
        (scenario) => scenario.id === id,
      );
      if (matches.length !== 1)
        throw new Error(
          `В снимке прогона отсутствует однозначный сценарий ${id}`,
        );
      const parsed = CustomScenarioFileEntrySchema.safeParse(matches[0]);
      if (!parsed.success)
        throw new Error(`В снимке прогона повреждён сценарий ${id}`);
      return parsed.data;
    });
  }
  // Compatibility only for pre-snapshot queue records. New runs must never
  // re-read mutable steps or switch to a replacement with the same id.
  const scope = await runProjectScopeFilter(store, run);
  const current = await store.customScenarios
    .find({ id: { $in: [...ids] }, archived: false, ...scope })
    .toArray();
  return current.map((scenario) =>
    CustomScenarioFileEntrySchema.parse(scenario),
  );
}

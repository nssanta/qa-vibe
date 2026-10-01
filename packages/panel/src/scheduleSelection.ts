/** Editing schedule metadata must never broaden an explicit saved test list. */
export function scheduleScenarioSelection(
  schedule: { suite?: string; scenarios?: string[] } | undefined,
  suite: string,
  catalog: { id: string; suites: string[] }[],
): string[] | undefined {
  if (schedule && suite === (schedule.suite ?? "")) {
    return schedule.scenarios ? [...schedule.scenarios] : undefined;
  }
  return catalog
    .filter((scenario) => scenario.suites.includes(suite))
    .map((scenario) => scenario.id);
}

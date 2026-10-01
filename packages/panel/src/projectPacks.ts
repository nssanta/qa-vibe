import type { ProjectPackRef } from "./api/projects";
import type { RegisteredTestPack } from "./api/testPacks";

export function packRefKey(ref: ProjectPackRef): string {
  return `${ref.id}@${ref.version}`;
}

export function samePackRefs(
  a: ProjectPackRef[],
  b: ProjectPackRef[],
): boolean {
  const sorted = (refs: ProjectPackRef[]) =>
    refs.map((ref) => JSON.stringify([ref.id, ref.version])).sort();
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

export function findRegisteredPack(
  ref: ProjectPackRef,
  registry: RegisteredTestPack[],
): RegisteredTestPack | undefined {
  return registry.find(
    (pack) => pack.id === ref.id && pack.version === ref.version,
  );
}

/** One attached version per ID; replacing an unavailable version starts by removing it. */
export function availablePackChoices(
  refs: ProjectPackRef[],
  registry: RegisteredTestPack[],
): RegisteredTestPack[] {
  return registry.filter((pack) => !refs.some((ref) => ref.id === pack.id));
}

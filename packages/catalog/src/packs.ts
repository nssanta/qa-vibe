import { z } from "zod";
import { STEP_TEMPLATES, StepSchema, type StepTemplateDoc } from "./steps.js";

export interface TestPackManifest {
  id: string;
  version: string;
  title: string;
  playwrightProjects: string[];
  endpointRequirements: string[];
  credentialSlots: string[];
  safetyCapabilities: string[];
  stepTypes: string[];
  /** Trusted repository-relative executable assets for this immutable version. */
  runtime?: {
    sourceDir: string;
    inventoryPath?: string;
  };
  source?: {
    suiteVersion: string;
    checksum: string;
    /** Optional upstream Git revision captured at immutable import time. */
    commit?: string;
    acceptanceTests: number;
    acceptanceFiles: number;
    setupTests: number;
    setupFiles: number;
    nonAcceptance: number;
  };
  /** Explicit product gaps whose tests are deliberately retained as red signals. */
  knownProductGaps?: Array<{
    id: string;
    /** Repository-relative source path in this immutable snapshot. */
    sourcePath: string;
    /** Exact Playwright spec line in the immutable inventory. */
    line: number;
    reason: string;
  }>;
  /** Temporary disk fixtures which need preflight/cleanup awareness at run time. */
  heavyFixtures?: Array<{
    /** Repository-relative source path in this immutable snapshot. */
    sourcePath: string;
    /** Exact Playwright spec line in the immutable inventory. */
    line: number;
    tempFilePrefix: string;
    bytes: number;
    reason: string;
  }>;
}

export const GENERIC_WEB_PACK: TestPackManifest = {
  id: "generic-web",
  version: "1",
  title: "Universal web tests",
  playwrightProjects: ["custom-guest", "custom-auth"],
  endpointRequirements: ["web"],
  credentialSlots: [],
  safetyCapabilities: ["advanced-js"],
  stepTypes: STEP_TEMPLATES.map((template) => template.type),
};

/** Original, local-only demonstration of immutable source packs. */
export const ATLAS_DEMO_PACK: TestPackManifest = {
  id: "atlas-demo",
  version: "v1",
  title: "Atlas Store local demo",
  playwrightProjects: ["atlas"],
  endpointRequirements: ["web"],
  credentialSlots: [],
  safetyCapabilities: [],
  stepTypes: [],
  runtime: {
    sourceDir: "packs/atlas-demo/source-v1",
    inventoryPath: "packs/atlas-demo/inventory-v1.json",
  },
  source: {
    suiteVersion: "v1",
    checksum:
      "9b521584681aca328c1ef2614379bf517c7507269b5774a1201b6f9e9f93cc2c",
    acceptanceTests: 3,
    acceptanceFiles: 1,
    setupTests: 0,
    setupFiles: 0,
    nonAcceptance: 0,
  },
};

const currentRegistry = new Map(
  [GENERIC_WEB_PACK, ATLAS_DEMO_PACK].map((manifest) => [
    manifest.id,
    manifest,
  ]),
);
const versionRegistry = new Map(
  [GENERIC_WEB_PACK, ATLAS_DEMO_PACK].map((manifest) => [
    `${manifest.id}@${manifest.version}`,
    manifest,
  ]),
);

function cloneManifest(manifest: TestPackManifest): TestPackManifest {
  return {
    ...manifest,
    playwrightProjects: [...manifest.playwrightProjects],
    endpointRequirements: [...manifest.endpointRequirements],
    credentialSlots: [...manifest.credentialSlots],
    safetyCapabilities: [...manifest.safetyCapabilities],
    stepTypes: [...manifest.stepTypes],
    ...(manifest.runtime ? { runtime: { ...manifest.runtime } } : {}),
    ...(manifest.source ? { source: { ...manifest.source } } : {}),
    ...(manifest.knownProductGaps
      ? {
          knownProductGaps: manifest.knownProductGaps.map((gap) => ({
            ...gap,
          })),
        }
      : {}),
    ...(manifest.heavyFixtures
      ? {
          heavyFixtures: manifest.heavyFixtures.map((fixture) => ({
            ...fixture,
          })),
        }
      : {}),
  };
}

export function listTestPacks(): TestPackManifest[] {
  return Array.from(currentRegistry.values()).map(cloneManifest);
}

/** Resolve one exact historical/current version, or the current version if omitted. */
export function resolveTestPack(ref: {
  id: string;
  version?: string;
}): TestPackManifest {
  const manifest =
    ref.version !== undefined
      ? versionRegistry.get(`${ref.id}@${ref.version}`)
      : currentRegistry.get(ref.id);
  if (!manifest) {
    const current = currentRegistry.get(ref.id);
    if (current && ref.version) {
      throw new Error(
        `Версия test pack ${ref.id} не поддерживается: запрошена ${ref.version}, доступна ${current.version}`,
      );
    }
    throw new Error(`Неизвестный test pack: ${ref.id}`);
  }
  return cloneManifest(manifest);
}

export function resolveTestPacks(
  refs: Array<{ id: string; version?: string }> = [],
): TestPackManifest[] {
  const byId = new Map([
    ["generic-web", { id: "generic-web", version: "1" }],
    ...refs.map((ref) => [ref.id, ref] as const),
  ]);
  return Array.from(byId.values()).map((ref) => {
    return resolveTestPack(ref);
  });
}

export function stepTemplatesForPacks(
  refs: Array<{ id: string; version?: string }> = [],
): readonly StepTemplateDoc[] {
  const enabledTypes = new Set(
    resolveTestPacks(refs).flatMap((manifest) => manifest.stepTypes),
  );
  return STEP_TEMPLATES.filter((template) => enabledTypes.has(template.type));
}

export function stepsSchemaForPacks(
  refs: Array<{ id: string; version?: string }> = [],
) {
  const enabledTypes = new Set(
    resolveTestPacks(refs).flatMap((manifest) => manifest.stepTypes),
  );
  return z
    .array(
      StepSchema.superRefine((step, ctx) => {
        if (!enabledTypes.has(step.type)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Шаг ${step.type} не включён packs текущего проекта`,
          });
        }
      }),
    )
    .min(1, { message: "сценарий должен содержать хотя бы один шаг" });
}

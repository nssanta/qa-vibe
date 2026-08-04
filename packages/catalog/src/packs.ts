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
    acceptanceTests: number;
    acceptanceFiles: number;
    setupTests: number;
    setupFiles: number;
    nonAcceptance: number;
  };
}

const MARACUYA_STEP_TYPES = new Set([
  "upload_file",
  "login_email_code",
  "logout",
  "chat_ask",
  "chat_expect_reply",
  "select_model",
  "rename_chat",
  "delete_chat",
  "regenerate",
  "reply_message",
  "delete_message",
  "create_agent",
  "delete_agent",
]);

const coreStepTypes = STEP_TEMPLATES.map((template) => template.type).filter(
  (type) => !MARACUYA_STEP_TYPES.has(type),
);

export const GENERIC_WEB_PACK: TestPackManifest = {
  id: "generic-web",
  version: "1",
  title: "Универсальные web-тесты",
  playwrightProjects: ["custom-guest", "custom-auth"],
  endpointRequirements: ["web"],
  credentialSlots: [],
  safetyCapabilities: ["advanced-js"],
  stepTypes: coreStepTypes,
};

/** Historical runtime retained so snapshots/repeats stamped with v8 still resolve. */
export const MARACUYA_PACK_V8: TestPackManifest = {
  id: "maracuya",
  version: "2026-07-29-full-v8",
  title: "Maracuya acceptance (v8 historical)",
  playwrightProjects: [
    "unit",
    "web-guest",
    "web-auth",
    "web-free",
    "web-air",
    "web-plus",
    "web-pro",
    "admin",
    "telegram",
  ],
  endpointRequirements: ["web", "api"],
  credentialSlots: [
    "user",
    "admin",
    "tier.free",
    "tier.air",
    "tier.plus",
    "tier.pro",
    "telegram",
    "social",
  ],
  safetyCapabilities: ["spend", "destructive", "sms"],
  stepTypes: [...MARACUYA_STEP_TYPES],
  runtime: {
    sourceDir: "packs/maracuya/source-v8",
  },
  source: {
    suiteVersion: "2026-07-29-full-v8",
    checksum:
      "52e172ac6f77bfd8e81c7b1494f29681eaeafc7b3d92b481ccc1e4d4746888c5",
    acceptanceTests: 197,
    acceptanceFiles: 78,
    setupTests: 1,
    setupFiles: 1,
    nonAcceptance: 13,
  },
};

/** Historical runtime retained for runs created before the v20 import. */
export const MARACUYA_PACK_V9: TestPackManifest = {
  ...MARACUYA_PACK_V8,
  version: "2026-07-29-full-v9",
  title: "Maracuya acceptance (v9 historical)",
  runtime: {
    sourceDir: "packs/maracuya/source-v9",
    inventoryPath: "packs/maracuya/inventory-v9.json",
  },
  source: {
    suiteVersion: "2026-07-29-full-v9",
    checksum:
      "673e8285bf51b7d2f115276bbf6c52c9521621311cd61cfebdc473e23f8c1553",
    acceptanceTests: 197,
    acceptanceFiles: 78,
    setupTests: 1,
    setupFiles: 1,
    nonAcceptance: 13,
  },
};

/** Current Maracuya runtime and inventory. */
export const MARACUYA_PACK: TestPackManifest = {
  ...MARACUYA_PACK_V9,
  version: "2026-08-03-full-v20",
  title: "Maracuya acceptance",
  runtime: {
    sourceDir: "packs/maracuya/source-v20",
    inventoryPath: "packs/maracuya/inventory-v20.json",
  },
  source: {
    suiteVersion: "2026-08-03-full-v20",
    checksum:
      "4e6aa28779005b013333755d00679a4fa24806b2f2acf79147b3d0cbeabca561",
    acceptanceTests: 203,
    acceptanceFiles: 82,
    setupTests: 1,
    setupFiles: 1,
    nonAcceptance: 13,
  },
};

const currentRegistry = new Map(
  [GENERIC_WEB_PACK, MARACUYA_PACK].map((manifest) => [manifest.id, manifest]),
);
const versionRegistry = new Map(
  [
    GENERIC_WEB_PACK,
    MARACUYA_PACK_V8,
    MARACUYA_PACK_V9,
    MARACUYA_PACK,
  ].map((manifest) => [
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

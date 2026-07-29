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
  source?: {
    suiteVersion: string;
    checksum: string;
    acceptanceTests: number;
    nonAcceptance: number;
  };
}

const MARACUYA_STEP_TYPES = new Set([
  "login_email_code",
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

export const MARACUYA_PACK: TestPackManifest = {
  id: "maracuya",
  version: "2026-07-29-full-v8",
  title: "Maracuya acceptance",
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
  source: {
    suiteVersion: "2026-07-29-full-v8",
    checksum:
      "52e172ac6f77bfd8e81c7b1494f29681eaeafc7b3d92b481ccc1e4d4746888c5",
    acceptanceTests: 198,
    nonAcceptance: 13,
  },
};

const registry = new Map(
  [GENERIC_WEB_PACK, MARACUYA_PACK].map((manifest) => [manifest.id, manifest]),
);

export function listTestPacks(): TestPackManifest[] {
  return Array.from(registry.values()).map((manifest) => ({
    ...manifest,
    playwrightProjects: [...manifest.playwrightProjects],
    endpointRequirements: [...manifest.endpointRequirements],
    credentialSlots: [...manifest.credentialSlots],
    safetyCapabilities: [...manifest.safetyCapabilities],
    stepTypes: [...manifest.stepTypes],
  }));
}

export function resolveTestPacks(
  refs: Array<{ id: string; version?: string }> = [],
): TestPackManifest[] {
  const byId = new Map([
    ["generic-web", { id: "generic-web", version: "1" }],
    ...refs.map((ref) => [ref.id, ref] as const),
  ]);
  return Array.from(byId.values()).map((ref) => {
    const id = ref.id;
    const manifest = registry.get(id);
    if (!manifest) throw new Error(`Неизвестный test pack: ${id}`);
    if (ref.version && ref.version !== manifest.version) {
      throw new Error(
        `Версия test pack ${id} не поддерживается: запрошена ${ref.version}, доступна ${manifest.version}`,
      );
    }
    return manifest;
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

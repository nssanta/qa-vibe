/**
 * Subscription-tier capability matrix for the maracuya platform.
 *
 * The source of truth is the backend limits table
 * (cost-service/internal/entitlement/limits.go) and the frontend upgrade-modal
 * copy (maracuya_web/.../limitModalContent.ts). Keep this file in sync with those
 * two when the product spec changes — the tier specs assert against it verbatim.
 */

/** Bot "model class" as configured per-bot in bots-service (PublicBotListItem.tier). */
export type BotTier = 'base' | 'plus' | 'pro';

/** Paid subscription plans that need a pre-seeded account to exercise. */
export const PAID_TIERS = ['free', 'air', 'plus', 'pro'] as const;
export type PaidTier = (typeof PAID_TIERS)[number];

/** All tiers, including the auto-bootstrapped guest. */
export type Tier = 'guest' | PaidTier;

/**
 * Exact ChoosePlan modal titles (Russian, the default UI language).
 * Mirrors limitModalContent.ts. The `featurePlus`/`featurePro` variants are what
 * the chat surface shows when a plan is not high enough for a model class.
 */
export const MODAL_TITLE = {
  /** Chatting a plus-class model on a plan below Plus (free/air). */
  featurePlus: 'Доступно в Plus и Pro',
  /** Chatting a pro-class model, or a Pro-only feature (KB), below Pro. */
  featurePro: 'Доступно только в Pro',
} as const;

export interface TierExpectation {
  /** Plan string `/payments/user/subscription` should report for a correct seed. */
  plan: PaidTier;
  /** Bot model classes this plan may chat with without a gate. */
  allowedModelTiers: BotTier[];
  /** Expected modal title when chatting a plus-class model, or null when allowed. */
  plusModelGateTitle: string | null;
  /** Expected modal title when chatting a pro-class model, or null when allowed. */
  proModelGateTitle: string | null;
  /** May create and use private (personal) agents. */
  privateBotsAllowed: boolean;
  /** May attach a knowledge base to an agent (Pro-only feature). */
  knowledgeBaseAllowed: boolean;
  /** May set a personal provider API key on an agent (Plus+). */
  customApiKeyAllowed: boolean;
  /** Image generation is available at all (guest cannot; free has a lifetime cap). */
  imagesAllowed: boolean;
  /** Files allowed per chat message (FilesToChat). 0 means uploads are forbidden. */
  filesPerMessage: number;
}

/**
 * Per-tier expectations. Values trace to limits.go:142-218 (canonical matrix) and
 * limitModalContent.ts (modal titles).
 */
export const TIER_EXPECTATIONS: Record<PaidTier, TierExpectation> = {
  free: {
    plan: 'free',
    allowedModelTiers: ['base'],
    plusModelGateTitle: MODAL_TITLE.featurePlus,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: false,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: false,
    imagesAllowed: true, // lifetime cap of 3, but generation is reachable
    filesPerMessage: 1,
  },
  air: {
    plan: 'air',
    allowedModelTiers: ['base'],
    plusModelGateTitle: MODAL_TITLE.featurePlus,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: false,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
  plus: {
    plan: 'plus',
    allowedModelTiers: ['base', 'plus'],
    plusModelGateTitle: null,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: true,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
  pro: {
    plan: 'pro',
    allowedModelTiers: ['base', 'plus', 'pro'],
    plusModelGateTitle: null,
    proModelGateTitle: null,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: true,
    customApiKeyAllowed: true,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
};

/** Type guard: is a string one of the paid tiers we can seed. */
export function isPaidTier(value: string): value is PaidTier {
  return (PAID_TIERS as readonly string[]).includes(value);
}

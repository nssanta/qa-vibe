// maracuya-доменное — не ядро; для другого продукта — свой domain-пакет.
//
// Перенесено из `src/tiers.ts` без изменения логики (задача #46, орг.
// изоляция maracuya-специфики от ядра e2e-пакета).

/**
 * Матрица возможностей тарифных планов платформы maracuya.
 *
 * Источник истины — таблица лимитов бэкенда (calculation-service/internal/
 * entitlement/limits.go, matrix) и текст модалок апгрейда фронта
 * (maracuya_web/src/components/ChatPage/new/limitModalContent.ts,
 * getLimitModalContent). Сверено вручную 2026-07-22 — расхождений не найдено
 * (см. отчёт агента). При изменении продуктовой матрицы синхронизировать
 * файл заново — тест-спеки тарифов сверяются с ним буквально.
 */

/** Класс модели бота, как он приходит в PublicBotListItem.tier (bots-service). */
export type BotTier = "base" | "plus" | "pro";

/** Платные тарифы, для которых нужен предсеянный аккаунт. */
export const PAID_TIERS = ["free", "air", "plus", "pro"] as const;
export type PaidTier = (typeof PAID_TIERS)[number];

/** Все тарифы, включая автобутстрапящегося гостя. */
export type Tier = "guest" | PaidTier;

/**
 * Точные заголовки модалки ChoosePlan (русский, дефолтный язык интерфейса).
 * 1-в-1 с limitModalContent.ts (t(..., "дефолт") — переводы не подключены в
 * тестовом окружении, поэтому в UI рендерится именно значение по умолчанию).
 */
export const MODAL_TITLE = {
  /** Чат с plus-моделью на тарифе ниже Plus (free/air). */
  featurePlus: "Доступно в Plus и Pro",
  /** Чат с pro-моделью (или Pro-фича вроде базы знаний) ниже Pro. */
  featurePro: "Доступно только в Pro",
} as const;

export interface TierExpectation {
  /** Значение `plan`, которое должен вернуть `/payments/user/subscription` для корректного сида. */
  plan: PaidTier;
  /** Классы моделей ботов, доступные этому тарифу без гейта. */
  allowedModelTiers: BotTier[];
  /** Ожидаемый заголовок модалки при попытке чата с plus-моделью, либо null, если разрешено. */
  plusModelGateTitle: string | null;
  /** Ожидаемый заголовок модалки при попытке чата с pro-моделью, либо null, если разрешено. */
  proModelGateTitle: string | null;
  /** Может создавать и использовать приватных (личных) агентов. */
  privateBotsAllowed: boolean;
  /** Может подключить базу знаний к агенту (только Pro). */
  knowledgeBaseAllowed: boolean;
  /** Может задать личный API-ключ провайдера на агенте (Plus+). */
  customApiKeyAllowed: boolean;
  /** Генерация изображений доступна хоть в каком-то виде (у free — лимит на весь срок жизни аккаунта). */
  imagesAllowed: boolean;
  /** Файлов на сообщение в чате (FilesToChat). 0 — загрузка запрещена. */
  filesPerMessage: number;
}

/**
 * Матрица ожиданий по тарифам. Значения проверены по limits.go:142-218
 * (канонический matrix) и limitModalContent.ts (заголовки модалок).
 */
export const TIER_EXPECTATIONS: Record<PaidTier, TierExpectation> = {
  free: {
    plan: "free",
    allowedModelTiers: ["base"],
    plusModelGateTitle: MODAL_TITLE.featurePlus,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: false,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: false,
    imagesAllowed: true, // лимит 3 за весь срок жизни, но генерация достижима
    filesPerMessage: 1,
  },
  air: {
    plan: "air",
    allowedModelTiers: ["base"],
    plusModelGateTitle: MODAL_TITLE.featurePlus,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: false,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
  plus: {
    plan: "plus",
    allowedModelTiers: ["base", "plus"],
    plusModelGateTitle: null,
    proModelGateTitle: MODAL_TITLE.featurePro,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: false,
    customApiKeyAllowed: true,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
  pro: {
    plan: "pro",
    allowedModelTiers: ["base", "plus", "pro"],
    plusModelGateTitle: null,
    proModelGateTitle: null,
    privateBotsAllowed: true,
    knowledgeBaseAllowed: true,
    customApiKeyAllowed: true,
    imagesAllowed: true,
    filesPerMessage: 5,
  },
};

/** Type guard: является ли строка одним из платных тарифов, которые мы умеем сеять. */
export function isPaidTier(value: string): value is PaidTier {
  return (PAID_TIERS as readonly string[]).includes(value);
}

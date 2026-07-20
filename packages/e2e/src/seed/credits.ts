import type { CreditResult, SeedTargets } from "./types";

/**
 * Единица измерения `amount` повторяет Go-эталон (creditBalance в
 * api-gateway/test/integration/e2e_helpers_test.go:188-216): в тело
 * отправляется целое число `amount` вместе с `currency`, без каких-либо
 * пересчётов на стороне клиента. Payment-service сам трактует единицу (эталон
 * сидит по 5000 на валюту). Мы НЕ домысливаем «копейки vs рубли» — передаём
 * ровно то же целое, что и Go.
 *
 * Валюты, которые сидит Go (seedBalance): GT и RUB — payment-service гейтит
 * доступ к чату по валюте по умолчанию (GT на global-стеке, RUB на RU-стеке),
 * поэтому нужно пополнять обе.
 */
export const SEED_CURRENCIES = ["GT", "RUB"] as const;

/** Причина операции, как в Go-эталоне (reason: "welcome_bonus"). */
const CREDIT_REASON = "welcome_bonus";

/** Тело запроса пополнения баланса payment-service. */
export interface CreditBody {
  operation_id: string;
  amount: number;
  currency: string;
  reason: string;
}

/**
 * Строит тело credit-запроса 1-в-1 с Go-эталоном:
 *   { operation_id, amount, currency, reason }.
 * operation_id по умолчанию делается идемпотентным на основе валюты, userId и
 * времени (Go использует UnixNano; здесь Date.now() в мс — валюта в ключе
 * разводит одновременные GT/RUB).
 *
 * @param params - параметры пополнения.
 * @param params.userId - id пользователя.
 * @param params.amount - целочисленная сумма (см. заметку о единице выше).
 * @param params.currency - валюта (например GT или RUB).
 * @param params.operationId - явный operation_id (для детерминированных тестов).
 * @param params.reason - причина; по умолчанию "welcome_bonus".
 * @param params.now - метка времени в мс для генерации operation_id.
 * @returns Тело запроса.
 */
export function buildCreditBody(params: {
  userId: string;
  amount: number;
  currency: string;
  operationId?: string;
  reason?: string;
  now?: number;
}): CreditBody {
  const now = params.now ?? Date.now();
  return {
    operation_id:
      params.operationId ??
      `e2e-seed-${params.currency}-${params.userId}-${now}`,
    amount: params.amount,
    currency: params.currency,
    reason: params.reason ?? CREDIT_REASON,
  };
}

/**
 * Формирует текст ошибки для неуспешного ответа payment-service.
 *
 * @param status - HTTP-статус.
 * @param bodyText - тело ответа (текст).
 * @returns Строку для Error.
 */
export function creditErrorMessage(status: number, bodyText: string): string {
  return `seed/creditBalance: status=${status} body=${bodyText}`;
}

/**
 * Возвращает базовый URL payment-service (без хвостового слэша) или бросает
 * понятную ошибку.
 *
 * @param targets - точки подключения.
 * @returns Базовый URL внутреннего API payment-service.
 */
function requirePaymentUrl(targets: SeedTargets): string {
  const url = targets.paymentInternalUrl?.trim();
  if (!url) {
    throw new Error("seed/credits: targets.paymentInternalUrl is required");
  }
  return url.replace(/\/+$/, "");
}

/**
 * Возвращает X-Service-Token или бросает понятную ошибку.
 *
 * @param targets - точки подключения.
 * @returns Значение сервисного токена.
 */
function requireToken(targets: SeedTargets): string {
  const token = targets.paymentServiceToken?.trim();
  if (!token) {
    throw new Error("seed/credits: targets.paymentServiceToken is required");
  }
  return token;
}

/**
 * Пополняет баланс пользователя одной валютой через внутренний эндпоинт
 * payment-service: POST {paymentInternalUrl}/api/v1/payments/internal/
 * balances/{userId}/credit с заголовком X-Service-Token.
 *
 * @param targets - точки подключения (нужны paymentInternalUrl и token).
 * @param userId - id пользователя.
 * @param amount - целочисленная сумма (см. заметку о единице в модуле).
 * @param currency - валюта (по умолчанию RUB).
 * @param options - переопределение operation_id (для идемпотентности/тестов).
 * @returns { operationId, currency, status }.
 */
export async function creditBalance(
  targets: SeedTargets,
  userId: string,
  amount: number,
  currency = "RUB",
  options?: { operationId?: string },
): Promise<CreditResult> {
  const base = requirePaymentUrl(targets);
  const token = requireToken(targets);
  const body = buildCreditBody({
    userId,
    amount,
    currency,
    operationId: options?.operationId,
  });

  const res = await fetch(
    `${base}/api/v1/payments/internal/balances/${encodeURIComponent(userId)}/credit`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Service-Token": token,
      },
      body: JSON.stringify(body),
    },
  );

  if (res.status >= 300) {
    const text = await res.text().catch(() => "");
    throw new Error(creditErrorMessage(res.status, text));
  }
  return { operationId: body.operation_id, currency, status: res.status };
}

/**
 * Пополняет баланс во всех валютах, которые сидит Go-эталон (GT и RUB), —
 * аналог seedBalance из e2e_helpers_test.go. Иначе чат-тесты падают с
 * INSUFFICIENT_BALANCE на «другом» стеке.
 *
 * @param targets - точки подключения.
 * @param userId - id пользователя.
 * @param amount - целочисленная сумма на каждую валюту.
 * @returns Массив результатов по каждой валюте.
 */
export async function seedBalance(
  targets: SeedTargets,
  userId: string,
  amount: number,
): Promise<CreditResult[]> {
  const results: CreditResult[] = [];
  for (const currency of SEED_CURRENCIES) {
    results.push(await creditBalance(targets, userId, amount, currency));
  }
  return results;
}

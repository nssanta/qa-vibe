import type { PaidTier } from "../tiers";
import type { SeedTargets, SubscriptionResult } from "./types";

/**
 * Тело запроса `PUT .../payments/internal/subscriptions/{userId}`, 1-в-1 с
 * Go-эталоном (AdminService.SetUserSubscription,
 * api-gateway/internal/service/admin_service.go:877-896): `{ plan, set_by,
 * current_period_end? }` (RFC3339, если задан).
 */
export interface SetSubscriptionBody {
  plan: PaidTier;
  set_by: string;
  current_period_end?: string;
}

/** Кто выставляет тариф — попадает в `set_by` для аудита на стороне payment-service. */
const SET_BY = "qa-e2e-seed";

/**
 * Строит тело запроса выставления подписки, 1-в-1 с Go-эталоном.
 *
 * @param plan - целевой тариф.
 * @param currentPeriodEnd - дата окончания периода подписки; по умолчанию —
 *   далеко в будущем (см. `farFutureIso`), чтобы тариф не «слетел» между
 *   прогонами e2e (см. QA_GUIDE.md, разовая настройка тарифных аккаунтов).
 * @returns Тело запроса.
 */
export function buildSetSubscriptionBody(
  plan: PaidTier,
  currentPeriodEnd?: Date,
): SetSubscriptionBody {
  const body: SetSubscriptionBody = { plan, set_by: SET_BY };
  const end = currentPeriodEnd ?? farFutureDate();
  body.current_period_end = end.toISOString();
  return body;
}

/** Дата на 10 лет вперёд от текущего момента — «с большим запасом» для тестовых аккаунтов. */
function farFutureDate(): Date {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 10);
  return d;
}

/**
 * Возвращает базовый URL внутреннего API оплаты (без хвостового слэша) или
 * бросает понятную ошибку. Тот же таргет, что использует `credits.ts`
 * (`paymentInternalUrl`) — payment-service отдаёт и баланс, и подписки.
 *
 * @param targets - точки подключения.
 * @returns Базовый URL внутреннего API payment-service.
 */
function requirePaymentUrl(targets: SeedTargets): string {
  const url = targets.paymentInternalUrl?.trim();
  if (!url) {
    throw new Error(
      "seed/subscription: targets.paymentInternalUrl is required",
    );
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
    throw new Error(
      "seed/subscription: targets.paymentServiceToken is required",
    );
  }
  return token;
}

/**
 * Формирует текст ошибки для неуспешного ответа payment-service.
 *
 * @param status - HTTP-статус.
 * @param bodyText - тело ответа (текст).
 * @returns Строку для Error.
 */
export function setSubscriptionErrorMessage(
  status: number,
  bodyText: string,
): string {
  return `seed/setSubscription: status=${status} body=${bodyText}`;
}

/**
 * Принудительно выставляет пользователю тарифный план через внутренний
 * эндпоинт payment-service: `PUT {paymentInternalUrl}/api/v1/payments/
 * internal/subscriptions/{userId}` с заголовком `X-Service-Token`. Идемпотентно
 * (повторный вызов просто переустанавливает план/срок) — безопасно вызывать в
 * global-setup при каждом прогоне.
 *
 * @param targets - точки подключения (нужны paymentInternalUrl и token).
 * @param userId - id пользователя (hex ObjectID из users_db.users).
 * @param plan - целевой тариф (free/air/plus/pro).
 * @param currentPeriodEnd - опциональная явная дата окончания периода; по
 *   умолчанию — далеко в будущем (см. `buildSetSubscriptionBody`).
 * @returns Результат выставления подписки, как его вернул payment-service.
 */
export async function setSubscription(
  targets: SeedTargets,
  userId: string,
  plan: PaidTier,
  currentPeriodEnd?: Date,
): Promise<SubscriptionResult> {
  const base = requirePaymentUrl(targets);
  const token = requireToken(targets);
  const body = buildSetSubscriptionBody(plan, currentPeriodEnd);

  const res = await fetch(
    `${base}/api/v1/payments/internal/subscriptions/${encodeURIComponent(userId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Service-Token": token,
      },
      body: JSON.stringify(body),
    },
  );

  const text = await res.text().catch(() => "");
  if (res.status >= 300) {
    throw new Error(setSubscriptionErrorMessage(res.status, text));
  }
  // Ответ payment-service — snake_case JSON (см. Go SubscriptionResult);
  // проецируем в camelCase, как принято в остальном seed/*.
  const parsed = text
    ? (JSON.parse(text) as {
        plan?: string;
        status?: string;
        current_period_end?: string;
      })
    : {};
  return {
    plan: parsed.plan ?? plan,
    status: parsed.status,
    currentPeriodEnd: parsed.current_period_end,
  };
}

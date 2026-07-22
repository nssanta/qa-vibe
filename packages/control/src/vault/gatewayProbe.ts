import type { GatewayTarget } from "./gatewayTarget.js";

/** Результат пробинга живости сессии. */
export interface ProbeResult {
  /** Жива ли сессия (роль пользователя определена и не "guest"). */
  alive: boolean;
  /** Роль пользователя из ответа шлюза (если удалось распознать). */
  role?: string;
}

/**
 * Пробинг живости сессии: СЕРВЕРНЫЙ запрос к приватному API шлюза
 * (`GET /users/me`) с кукой `maracuya_session`. Серверный fetch (не браузер) —
 * cross-origin ограничения не мешают.
 *
 * `alive=true`, только если ответ 2xx И роль пользователя определена и не
 * `"guest"` (гостевая роль означает, что сессия истекла / не залогинена —
 * гейтвей отдаёт гостя вместо ошибки).
 *
 * @param target        Адреса стенда (см. {@link gatewayTargetFromEnv}).
 * @param sessionCookie Значение куки `maracuya_session`.
 * @param fetchImpl     Реализация fetch (для тестов — стаб; по умолчанию — глобальный fetch).
 * @returns Результат пробинга.
 */
export async function probeSessionAlive(
  target: GatewayTarget,
  sessionCookie: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeResult> {
  // urls.api оканчивается на /api/v1 (см. packages/e2e/src/env/profiles.ts) —
  // приватная поверхность того же шлюза висит на /private/api/v1.
  const privateBase = target.apiUrl.replace(/\/api\/v1$/, "/private/api/v1");
  const res = await fetchImpl(`${privateBase}/users/me`, {
    headers: {
      Cookie: `maracuya_session=${sessionCookie}`,
      Origin: target.webUrl,
    },
  });
  // 401/403 — шлюз явно отверг куку: сессия протухла/невалидна (достоверный
  // отрицательный ответ). Проверено прямым запросом к dev-шлюзу без куки:
  // GET /gateway/private/api/v1/users/me → 401, т.е. эндпоинт существует.
  if (res.status === 401 || res.status === 403) return { alive: false };
  // Прочий не-2xx (5xx/404/таймаут-подобное) — это НЕ «сессия мертва», а
  // «проверить не удалось» (сбой шлюза/эндпоинта). Бросаем: вызывающий роут
  // вернёт 502 и НЕ пометит сессию невалидной — чтобы транзиентный сбой шлюза
  // не убивал заведомо рабочую сессию.
  if (!res.ok) {
    throw new Error(`gateway probe: неожиданный статус ${res.status}`);
  }
  // Ответ может отдавать роль и плоско ({role}), и вложенно ({user:{role}}) —
  // принимаем оба варианта, не завязываясь на конкретную форму.
  const body = (await res.json().catch(() => ({}))) as {
    role?: string;
    user?: { role?: string };
  };
  const role = body.role ?? body.user?.role;
  return {
    alive: role !== undefined && role !== "guest",
    ...(role !== undefined ? { role } : {}),
  };
}

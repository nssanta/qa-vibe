import type { GatewayTarget } from "./gatewayTarget.js";

/** Результат пробинга живости сессии. */
export interface ProbeResult {
  /** Жива ли сессия (роль пользователя определена и не "guest"). */
  alive: boolean;
  /** Роль пользователя из ответа шлюза (если удалось распознать). */
  role?: string;
}

/** Кука из storageState Playwright (нужны имя/значение/домен). */
interface StoredCookie {
  name?: string;
  value?: string;
  domain?: string;
}

/** Хост из URL (пустая строка при невалидном URL). */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * «Семья» хостов стенда для доменного отбора кук пробинга (см. код-ревью
 * FIX6): и API-хост (`api.*`, куда реально идёт запрос), и веб-хост (`chat.*`,
 * где сессия обычно и ставится браузером). Сессионная кука нередко приходит
 * host-only (домен в storageState = точный хост `chat.*`, без ведущей точки)
 * — при отборе кук ТОЛЬКО по api-хосту такая кука отбрасывалась бы как
 * «чужой домен» и пробинг ложно отдавал бы «сессия невалидна» (реальный
 * баг). Здесь — не буквальное повторение cross-origin правил браузера (это
 * серверная имитация «жива ли сессия платформы», см. докстринг
 * {@link buildGatewayCookieHeader}), а сознательно ОБЕ точки одного стенда —
 * не «слать всем кукам всё».
 */
function gatewayHostFamily(target: GatewayTarget): string[] {
  return [...new Set([hostOf(target.apiUrl), hostOf(target.webUrl)])].filter(
    Boolean,
  );
}

/**
 * Отправлять ли куку на хост(ы) шлюза: как в браузере — если домен куки не
 * задан (тестовые/безымянные — включаем) или является суффиксом ЛЮБОГО хоста
 * семьи (см. {@link gatewayHostFamily}), либо совпадает с ним точно (host-only
 * кука конкретного хоста семьи).
 */
function cookieMatchesHost(
  hosts: readonly string[],
  cookieDomain: string | undefined,
): boolean {
  if (cookieDomain === undefined || cookieDomain === "") return true;
  const d = cookieDomain.replace(/^\./, "");
  return hosts.some((host) => host === d || host.endsWith(`.${d}`));
}

/**
 * Собирает заголовок `Cookie` для запроса к шлюзу из ВСЕХ кук storageState,
 * подходящих по домену (как это делает браузер), — НЕ завязываясь на одно имя.
 *
 * Почему все, а не одна по имени: разные способы входа сохраняют разные имена
 * сессионной куки (напр. вход через Яндекс кладёт `maracuya_chat_session`, а не
 * `maracuya_session`), плюс рядом лежат посторонние куки провайдера (yandex.ru).
 * Шлём все куки нужного домена, а шлюз сам берёт нужную — так пробинг не врёт
 * из-за неверно угаданного имени куки.
 *
 * @param storageStateJson JSON storageState Playwright (строка).
 * @param target           Адреса стенда (для хоста шлюза).
 * @returns Строка `n1=v1; n2=v2` или null, если подходящих кук нет.
 */
export function buildGatewayCookieHeader(
  storageStateJson: string,
  target: GatewayTarget,
): string | null {
  let cookies: StoredCookie[];
  try {
    const st = JSON.parse(storageStateJson) as { cookies?: StoredCookie[] };
    cookies = Array.isArray(st.cookies) ? st.cookies : [];
  } catch {
    return null;
  }
  const hosts = gatewayHostFamily(target);
  const parts = cookies
    .filter(
      (c) =>
        typeof c.name === "string" &&
        c.name !== "" &&
        typeof c.value === "string",
    )
    .filter((c) => cookieMatchesHost(hosts, c.domain))
    .map((c) => `${c.name}=${c.value}`);
  return parts.length > 0 ? parts.join("; ") : null;
}

/**
 * Пробинг живости сессии: СЕРВЕРНЫЙ запрос к приватному API шлюза
 * (`GET /users/me`) с куками сессии. Серверный fetch (не браузер) —
 * cross-origin ограничения не мешают.
 *
 * `alive=true`, только если ответ 2xx И роль пользователя определена и не
 * `"guest"` (гостевая роль означает, что сессия истекла — гейтвей отдаёт гостя
 * вместо ошибки).
 *
 * @param target       Адреса стенда (см. {@link gatewayTargetFromEnv}).
 * @param cookieHeader Готовый заголовок Cookie (см. {@link buildGatewayCookieHeader}).
 * @param fetchImpl    Реализация fetch (для тестов — стаб; по умолчанию — глобальный fetch).
 * @returns Результат пробинга.
 */
export async function probeSessionAlive(
  target: GatewayTarget,
  cookieHeader: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeResult> {
  // urls.api оканчивается на /api/v1 (см. packages/e2e/src/env/profiles.ts) —
  // приватная поверхность того же шлюза висит на /private/api/v1. Проверено
  // прямым запросом: GET /gateway/private/api/v1/users/me без куки → 401.
  const privateBase = target.apiUrl.replace(/\/api\/v1$/, "/private/api/v1");
  const res = await fetchImpl(`${privateBase}/users/me`, {
    headers: {
      Cookie: cookieHeader,
      Origin: target.webUrl,
    },
  });
  // 401/403 — шлюз явно отверг куки: сессия протухла/невалидна (достоверный
  // отрицательный ответ).
  if (res.status === 401 || res.status === 403) return { alive: false };
  // Прочий не-2xx (5xx/404/…) — это НЕ «сессия мертва», а «проверить не удалось»
  // (сбой шлюза/эндпоинта). Бросаем: вызывающий роут вернёт 502 и НЕ пометит
  // сессию невалидной — чтобы транзиентный сбой шлюза не убивал рабочую сессию.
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

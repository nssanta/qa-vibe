import type { Cookie } from "@playwright/test";
import type { LoginResult, SeedTargets } from "./types";

// Разбор Set-Cookie продублирован из packages/e2e/src/auth/gateway.ts:
// тамошние parseSetCookie/collectCookies не экспортированы, а чужой файл мы не
// правим. Единственное отличие: домен по умолчанию берём из хоста gatewayUrl
// (а не из config.sessionCookieDomain), чтобы seed-модуль не зависел от config.ts.

/**
 * Разбирает одну строку заголовка Set-Cookie в дескриптор cookie Playwright.
 *
 * @param line - строка Set-Cookie.
 * @param fallbackDomain - домен по умолчанию, если в строке нет атрибута Domain.
 * @returns Cookie либо null, если строку не удалось разобрать.
 */
export function parseSetCookie(
  line: string,
  fallbackDomain: string,
): Cookie | null {
  const parts = line.split(";").map((p) => p.trim());
  const first = parts[0];
  if (!first) return null;
  const eq = first.indexOf("=");
  if (eq < 0) return null;
  const name = first.slice(0, eq);
  const value = first.slice(eq + 1);

  const cookie: Cookie = {
    name,
    value,
    domain: fallbackDomain,
    path: "/",
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: "Lax",
  };

  for (const attr of parts.slice(1)) {
    const [rawK, rawV] = attr.split("=");
    const k = (rawK ?? "").toLowerCase();
    const v = rawV?.trim();
    if (k === "domain" && v) cookie.domain = v.startsWith(".") ? v : `.${v}`;
    else if (k === "path" && v) cookie.path = v;
    else if (k === "httponly") cookie.httpOnly = true;
    else if (k === "secure") cookie.secure = true;
    else if (k === "max-age" && v)
      cookie.expires = Math.floor(Date.now() / 1000) + Number(v);
    else if (k === "samesite" && v) {
      const s = v.toLowerCase();
      cookie.sameSite =
        s === "none" ? "None" : s === "strict" ? "Strict" : "Lax";
    }
  }
  return cookie;
}

/**
 * Собирает все cookie из ответа fetch.
 *
 * @param res - ответ fetch.
 * @param fallbackDomain - домен по умолчанию для cookie без атрибута Domain.
 * @returns Массив cookie Playwright.
 */
function collectCookies(res: Response, fallbackDomain: string): Cookie[] {
  const raw =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie") ?? "").split(/,(?=[^;]+=)/);
  return raw
    .map((line) => parseSetCookie(line, fallbackDomain))
    .filter((c): c is Cookie => c !== null);
}

/**
 * Извлекает hostname из URL для домена cookie по умолчанию.
 *
 * @param url - базовый URL шлюза.
 * @returns hostname или пустую строку, если URL не парсится.
 */
function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * Логин по email + паролю: POST {gatewayUrl}/users/login.
 * Тело как в Go-эталоне (loginUser в e2e_helpers_test.go:119-149):
 * { email, password }; из ответа берём tokens.access_token и user.id.
 *
 * @param targets - точки подключения (нужен gatewayUrl — базовый URL API,
 *   уже с префиксом /gateway/api/v1).
 * @param email - адрес пользователя.
 * @param password - пароль в открытом виде.
 * @returns { token, cookies, userId }.
 */
export async function loginWithPassword(
  targets: SeedTargets,
  email: string,
  password: string,
): Promise<LoginResult> {
  const base = targets.gatewayUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/users/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  const raw = await res.text();
  if (res.status >= 300) {
    throw new Error(`seed/loginWithPassword: status=${res.status} body=${raw}`);
  }

  const data = raw
    ? (JSON.parse(raw) as {
        tokens?: { access_token?: string };
        user?: { id?: string };
      })
    : {};
  const token = data.tokens?.access_token ?? "";
  if (!token) {
    throw new Error(
      `seed/loginWithPassword: empty access_token in response: ${raw}`,
    );
  }
  const cookies = collectCookies(res, hostFromUrl(base));
  const userId = data.user?.id;
  return userId ? { token, cookies, userId } : { token, cookies };
}

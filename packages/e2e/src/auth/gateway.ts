import type { Cookie } from "@playwright/test";
import {
  urls,
  sessionCookieDomain,
  sessionCookieName,
  authConfig,
} from "../config";

export interface Session {
  /** Opaque gateway access token (also the session-cookie value). */
  token: string;
  /** Cookies to seed into a Playwright storage state. */
  cookies: Cookie[];
  /** Raw user object returned by the gateway. */
  user: Record<string, unknown>;
}

/** Parse one `Set-Cookie` header line into a Playwright cookie descriptor. */
function parseSetCookie(line: string): Cookie | null {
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
    domain: `.${sessionCookieDomain}`,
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

function collectCookies(res: Response): Cookie[] {
  // Node 20 undici exposes getSetCookie(); fall back to the combined header.
  const raw =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie") ?? "").split(/,(?=[^;]+=)/);
  return raw.map(parseSetCookie).filter((c): c is Cookie => c !== null);
}

async function postJSON(
  path: string,
  body: unknown,
  cookieHeader?: string,
): Promise<Response> {
  return fetch(`${urls.api}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
}

/** Забутстрапить анонимную гостевую сессию через `POST {authConfig.guestPath}` (дефолт `/users/guest`). */
export async function bootstrapGuest(): Promise<Session> {
  const res = await postJSON(authConfig.guestPath, {});
  if (!res.ok)
    throw new Error(
      `guest bootstrap failed: ${res.status} ${await res.text()}`,
    );
  const data = (await res.json()) as {
    tokens?: { access_token?: string };
    user?: Record<string, unknown>;
  };
  const token = data.tokens?.access_token ?? "";
  const cookies = collectCookies(res);
  if (!cookies.length && token) cookies.push(tokenCookie(token));
  return { token, cookies, user: data.user ?? {} };
}

/** Запросить код верификации (шаг 1 passwordless-логина). Путь и имя поля настраиваются через `authConfig`. */
export async function requestLoginCode(email: string): Promise<void> {
  const res = await postJSON(authConfig.requestCodePath, {
    [authConfig.emailField]: email,
  });
  if (!res.ok)
    throw new Error(
      `login/code failed for ${email}: ${res.status} ${await res.text()}`,
    );
}

/** Верифицировать код и вернуть аутентифицированную сессию (шаг 2 passwordless-логина). Пути и имена полей настраиваются через `authConfig`. */
export async function verifyCode(
  email: string,
  code: string,
): Promise<Session> {
  const res = await postJSON(authConfig.verifyPath, {
    [authConfig.emailField]: email,
    [authConfig.codeField]: code,
  });
  if (!res.ok)
    throw new Error(
      `verify failed for ${email}: ${res.status} ${await res.text()}`,
    );
  const data = (await res.json()) as {
    tokens?: { access_token?: string };
    user?: Record<string, unknown>;
  };
  const token = data.tokens?.access_token ?? "";
  const cookies = collectCookies(res);
  if (!cookies.length && token) cookies.push(tokenCookie(token));
  return { token, cookies, user: data.user ?? {} };
}

/** Build a session directly from a pre-obtained access token (no network round-trip). */
export function sessionFromToken(token: string): Session {
  return { token, cookies: [tokenCookie(token)], user: {} };
}

function tokenCookie(token: string): Cookie {
  return {
    name: sessionCookieName,
    value: token,
    domain: `.${sessionCookieDomain}`,
    path: "/",
    expires: Math.floor(Date.now() / 1000) + 5_184_000,
    httpOnly: true,
    secure: true,
    sameSite: "None",
  };
}

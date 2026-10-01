/**
 * Резолвер профиля окружения.
 *
 * `resolveProfile` — чистая функция: берёт словарь env-переменных (по умолчанию
 * `process.env`), выбирает встроенный профиль по `QA_ENV` (default `local`) и
 * накладывает точечные оверрайды. Никаких побочных эффектов (dotenv, файловая
 * система) здесь нет — это делает config.ts, а модуль остаётся легко тестируемым.
 */

import {
  builtinProfile,
  CODE_RETRIEVALS,
  ENV_CAPABILITIES,
  ENV_NAMES,
  type CodeRetrieval,
  type EnvCapability,
  type EnvName,
  type EnvProfile,
} from "./profiles";
import { targetsProduction } from "./safety";

/** Тип словаря env-переменных (совместим с `process.env`). */
export type EnvVars = Record<string, string | undefined>;

/** Прочитать непустую строковую переменную либо вернуть undefined. */
function read(env: EnvVars, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v === "" ? undefined : v;
}

/** Провалидировать и привести имя профиля из `QA_ENV`. */
function parseEnvName(raw: string): EnvName {
  if ((ENV_NAMES as readonly string[]).includes(raw)) {
    return raw as EnvName;
  }
  throw new Error(
    `Неизвестный QA_ENV='${raw}'. Допустимые значения: ${ENV_NAMES.join(", ")}.`,
  );
}

/** Разобрать CSV-список capability (полная замена набора профиля). */
function parseCapabilities(raw: string): EnvCapability[] {
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const item of items) {
    if (!(ENV_CAPABILITIES as readonly string[]).includes(item)) {
      throw new Error(
        `Неизвестная capability '${item}' в QA_CAPABILITIES. ` +
          `Допустимые значения: ${ENV_CAPABILITIES.join(", ")}.`,
      );
    }
  }
  // Убираем дубли, сохраняя порядок.
  return [...new Set(items)] as EnvCapability[];
}

/** Провалидировать и привести значение стратегии получения кода. */
function parseCodeRetrieval(raw: string, source: string): CodeRetrieval {
  if ((CODE_RETRIEVALS as readonly string[]).includes(raw)) {
    return raw as CodeRetrieval;
  }
  throw new Error(
    `Неизвестное значение '${raw}' в ${source}. ` +
      `Допустимые значения: ${CODE_RETRIEVALS.join(", ")}.`,
  );
}

/**
 * Собрать активный профиль окружения из env-переменных.
 *
 * Порядок: встроенный профиль по `QA_ENV` (default `local`) → точечные оверрайды.
 * Оверрайды:
 *  - URL-ы: `WEB_URL`, `ADMIN_URL`, `TELEGRAM_URL`, `API_URL`;
 *  - домен cookie: `SESSION_COOKIE_DOMAIN`;
 *  - имя cookie сессии: `E2E_SESSION_COOKIE_NAME`;
 *  - capability: `QA_CAPABILITIES` (CSV, ПОЛНАЯ замена набора);
 *  - стратегия кода: `QA_CODE_STRATEGY` (алиас) либо `E2E_CODE_STRATEGY` (легаси);
 *  - предохранители: `QA_ALLOW_CREDIT_SPEND`, `QA_ALLOW_DESTRUCTIVE` (`1` → true, `0` → false);
 *  - auth-flow: `QA_AUTH_GUEST_PATH`, `QA_AUTH_REQUEST_CODE_PATH`, `QA_AUTH_VERIFY_PATH`,
 *    `QA_AUTH_EMAIL_FIELD`, `QA_AUTH_CODE_FIELD` (см. `AuthEndpoints`).
 *
 * @param env Словарь переменных окружения (по умолчанию `process.env`).
 * @returns Активный `EnvProfile` (свежий объект, безопасно мутировать).
 * @throws Error При неизвестном `QA_ENV`, capability или значении стратегии кода.
 */
export function resolveProfile(env: EnvVars = process.env): EnvProfile {
  const profile = builtinProfile(parseEnvName(read(env, "QA_ENV") ?? "local"));

  // Точечные оверрайды URL-ов и домена cookie.
  const web = read(env, "WEB_URL");
  const admin = read(env, "ADMIN_URL");
  const telegram = read(env, "TELEGRAM_URL");
  const api = read(env, "API_URL");
  if (web !== undefined) profile.urls.web = web;
  if (admin !== undefined) profile.urls.admin = admin;
  if (telegram !== undefined) profile.urls.telegram = telegram;
  if (api !== undefined) profile.urls.api = api;

  // Production URL overrides must not inherit dev/local write permissions.
  // Explicit per-run QA_ALLOW_* switches below can still opt in independently.
  if (targetsProduction(profile)) {
    profile.safety = { allowCreditSpend: false, allowDestructive: false };
  }

  const cookieDomain = read(env, "SESSION_COOKIE_DOMAIN");
  if (cookieDomain !== undefined) profile.sessionCookieDomain = cookieDomain;

  const cookieName = read(env, "E2E_SESSION_COOKIE_NAME");
  if (cookieName !== undefined) profile.sessionCookieName = cookieName;

  // Полная замена набора capability.
  const caps = read(env, "QA_CAPABILITIES");
  if (caps !== undefined) profile.capabilities = parseCapabilities(caps);

  // Стратегия получения кода: QA_CODE_STRATEGY (новый алиас) имеет приоритет над
  // легаси-переменной E2E_CODE_STRATEGY, которая продолжает работать как раньше.
  const qaCode = read(env, "QA_CODE_STRATEGY");
  const legacyCode = read(env, "E2E_CODE_STRATEGY");
  if (qaCode !== undefined) {
    profile.codeRetrieval = parseCodeRetrieval(qaCode, "QA_CODE_STRATEGY");
  } else if (legacyCode !== undefined) {
    profile.codeRetrieval = parseCodeRetrieval(legacyCode, "E2E_CODE_STRATEGY");
  }

  // Предохранители: если переменная задана — явно выставляем булев флаг ('1' → true).
  const creditSpend = read(env, "QA_ALLOW_CREDIT_SPEND");
  if (creditSpend !== undefined)
    profile.safety.allowCreditSpend = creditSpend === "1";
  const destructive = read(env, "QA_ALLOW_DESTRUCTIVE");
  if (destructive !== undefined)
    profile.safety.allowDestructive = destructive === "1";

  // Точечные оверрайды путей/полей auth-flow (гость/OTP-логин, см. `auth/gateway.ts`).
  const guestPath = read(env, "QA_AUTH_GUEST_PATH");
  if (guestPath !== undefined) profile.authConfig.guestPath = guestPath;
  const requestCodePath = read(env, "QA_AUTH_REQUEST_CODE_PATH");
  if (requestCodePath !== undefined)
    profile.authConfig.requestCodePath = requestCodePath;
  const verifyPath = read(env, "QA_AUTH_VERIFY_PATH");
  if (verifyPath !== undefined) profile.authConfig.verifyPath = verifyPath;
  const emailField = read(env, "QA_AUTH_EMAIL_FIELD");
  if (emailField !== undefined) profile.authConfig.emailField = emailField;
  const codeField = read(env, "QA_AUTH_CODE_FIELD");
  if (codeField !== undefined) profile.authConfig.codeField = codeField;

  return profile;
}

export type {
  CodeRetrieval,
  EnvCapability,
  EnvName,
  EnvProfile,
  EnvUrls,
  EnvSafety,
  AuthEndpoints,
} from "./profiles";
export {
  ENV_CAPABILITIES,
  ENV_NAMES,
  CODE_RETRIEVALS,
  builtinProfile,
} from "./profiles";

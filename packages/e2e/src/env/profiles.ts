/**
 * Профили окружений для e2e-прогонов.
 *
 * Раньше конфиг был набором плоских env-переменных с дефолтом на RU-прод. Профиль
 * агрегирует всё, что различается между стендами (URL-ы, домен cookie, набор
 * доступных возможностей, способ получения кода логина и «предохранители»
 * безопасности), в один самодостаточный объект. `resolveProfile` (см. ./index.ts)
 * берёт встроенный профиль по `QA_ENV` и накладывает точечные env-оверрайды.
 */

/**
 * Возможности стенда, которыми e2e-тесты могут пользоваться напрямую.
 *  - `mongo-direct`     — прямой доступ к MongoDB стенда (чтение кода логина и т.п.).
 *  - `internal-seeding` — засев данных через внутренние (X-Internal-Secret) эндпоинты.
 *  - `credit-topup`     — пополнение баланса тестового пользователя.
 *  - `llm`              — реальные вызовы LLM разрешены.
 *  - `chat-spend`       — реальная отправка чата, списывающая квоту/кредиты.
 */
export type EnvCapability =
  "mongo-direct" | "internal-seeding" | "credit-topup" | "llm" | "chat-spend";

/** Способ получения кода верификации при passwordless-логине. */
export type CodeRetrieval = "mongo" | "env" | "hitl" | "grafana" | "none";

/** Имя встроенного профиля окружения. */
export type EnvName = "local" | "dev" | "prod";

/** URL-ы фронтендов и API-шлюза стенда. */
export interface EnvUrls {
  web: string;
  admin: string;
  telegram: string;
  api: string;
}

/** «Предохранители» — что тестам разрешено делать с реальными деньгами/данными. */
export interface EnvSafety {
  /** Разрешено ли списание кредитов/квоты (реальный chat/LLM-spend). */
  allowCreditSpend: boolean;
  /** Разрешены ли деструктивные операции (удаление/мутации данных стенда). */
  allowDestructive: boolean;
}

/**
 * Эндпоинты и имена полей passwordless auth-flow шлюза (гость/OTP-логин).
 * Сам flow универсален (email/SMS-код — гость → запрос кода → верификация),
 * различаются только пути и имена полей тела запроса между площадками — см.
 * `auth/gateway.ts`, который строит запросы из этого конфига.
 */
export interface AuthEndpoints {
  /** Путь бутстрапа гостевой сессии, `POST <guestPath>` с пустым телом. */
  guestPath: string;
  /** Путь запроса кода логина, `POST <requestCodePath> { [emailField]: email }`. */
  requestCodePath: string;
  /** Путь верификации кода, `POST <verifyPath> { [emailField]: email, [codeField]: code }`. */
  verifyPath: string;
  /** Имя поля идентификатора (email/телефон) в теле запросов. */
  emailField: string;
  /** Имя поля OTP-кода в теле запроса верификации. */
  codeField: string;
}

/** Полное описание окружения, на котором прогоняются e2e-тесты. */
export interface EnvProfile {
  name: EnvName;
  urls: EnvUrls;
  sessionCookieDomain: string;
  /** Имя сессионной cookie шлюза (значение — access-токен, см. `auth/gateway.ts`). */
  sessionCookieName: string;
  capabilities: EnvCapability[];
  codeRetrieval: CodeRetrieval;
  safety: EnvSafety;
  /** Пути/поля auth-flow шлюза (гость/OTP-логин), см. `AuthEndpoints`. */
  authConfig: AuthEndpoints;
}

/** Полный набор возможностей, доступный на не-прод стендах. */
const FULL_CAPABILITIES: readonly EnvCapability[] = [
  "mongo-direct",
  "internal-seeding",
  "credit-topup",
  "llm",
  "chat-spend",
];

/**
 * Дефолтные пути/поля auth-flow — ТЕКУЩИЕ значения шлюза maracuya. Общий
 * объект для всех трёх встроенных профилей (prod/dev/local), т.к. это один и
 * тот же гейтвей — чтобы не разъезжались копии при правках. `defaultAuthConfig()`
 * возвращает свежую копию (см. `builtinProfile` — профиль должен быть
 * независимо мутируемым).
 */
const DEFAULT_AUTH_CONFIG: AuthEndpoints = {
  guestPath: "/users/guest",
  requestCodePath: "/users/login/code",
  verifyPath: "/users/verify",
  emailField: "email",
  codeField: "token",
};

/** Свежая копия дефолтного auth-конфига (см. `DEFAULT_AUTH_CONFIG`). */
function defaultAuthConfig(): AuthEndpoints {
  return { ...DEFAULT_AUTH_CONFIG };
}

/**
 * Фабрики встроенных профилей. Каждая возвращает СВЕЖИЙ объект, чтобы вызывающий
 * код мог безопасно мутировать результат (накладывать оверрайды) без риска
 * поломать общий синглтон.
 */
const BUILTIN_FACTORIES: Record<EnvName, () => EnvProfile> = {
  // Прод RU-стенд. По решению владельца прод работает В ПОЛНОМ режиме (как dev):
  // тесты МОГУТ тратить кредиты и выполнять деструктивные действия — они и должны
  // искать баги на боевом. Инфра-доступ (прямой Mongo/seeding) на проде всё равно
  // недоступен, поэтому capabilities пусты и codeRetrieval — только через env.
  // Дополнительная страховка от случайного запуска — подтверждение в UI (панель).
  prod: () => ({
    name: "prod",
    urls: {
      web: "https://chat.maracuya.ru",
      admin: "https://admin-panel.maracuya.ru",
      telegram: "https://telegram.maracuya.ru",
      api: "https://api.maracuya.ru/gateway/api/v1",
    },
    sessionCookieDomain: "maracuya.ru",
    sessionCookieName: "maracuya_session",
    capabilities: [],
    codeRetrieval: "env",
    safety: { allowCreditSpend: true, allowDestructive: true },
    authConfig: defaultAuthConfig(),
  }),

  // Dev-стенд maracuya.dev. Полный набор возможностей: можно ходить в Mongo,
  // засевать данные, пополнять баланс и реально тратить на чат/LLM.
  dev: () => ({
    name: "dev",
    urls: {
      web: "https://chat.maracuya.dev",
      admin: "https://admin-panel.maracuya.dev",
      telegram: "https://telegram.maracuya.dev",
      api: "https://api.maracuya.dev/gateway/api/v1",
    },
    sessionCookieDomain: "maracuya.dev",
    sessionCookieName: "maracuya_session",
    capabilities: [...FULL_CAPABILITIES],
    codeRetrieval: "mongo",
    safety: { allowCreditSpend: true, allowDestructive: true },
    authConfig: defaultAuthConfig(),
  }),

  // Локальный стек. web/api — на localhost; admin/telegram — заглушки на localhost,
  // которые при необходимости переопределяются через ADMIN_URL/TELEGRAM_URL.
  local: () => ({
    name: "local",
    urls: {
      web: "http://localhost:3000",
      admin: "http://localhost:3001",
      telegram: "http://localhost:3002",
      api: "http://127.0.0.1:8000/gateway/api/v1",
    },
    sessionCookieDomain: "localhost",
    sessionCookieName: "maracuya_session",
    capabilities: [...FULL_CAPABILITIES],
    codeRetrieval: "mongo",
    safety: { allowCreditSpend: true, allowDestructive: true },
    authConfig: defaultAuthConfig(),
  }),
};

/** Список допустимых имён профилей (для валидации QA_ENV и сообщений об ошибке). */
export const ENV_NAMES: readonly EnvName[] = ["local", "dev", "prod"];

/** Список допустимых capability (для валидации QA_CAPABILITIES). */
export const ENV_CAPABILITIES: readonly EnvCapability[] = [
  ...FULL_CAPABILITIES,
];

/** Список допустимых значений стратегии получения кода (для валидации). */
export const CODE_RETRIEVALS: readonly CodeRetrieval[] = [
  "mongo",
  "env",
  "hitl",
  "grafana",
  "none",
];

/**
 * Вернуть свежую (независимую) копию встроенного профиля по имени.
 *
 * @param name Имя профиля (`local` | `dev` | `prod`).
 * @returns Новый объект `EnvProfile`, который можно безопасно мутировать.
 */
export function builtinProfile(name: EnvName): EnvProfile {
  return BUILTIN_FACTORIES[name]();
}

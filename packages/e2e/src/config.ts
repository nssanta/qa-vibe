import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveProfile } from "./env";
import type { EnvProfile } from "./env";
import { isChatAllowed } from "./env/safety";

const here = dirname(fileURLToPath(import.meta.url));
export const rootDir = resolve(here, "..");

// Isolated fixture/unit harnesses explicitly opt out of local credentials.
// Existing CLI runs still load .env without overriding real env vars.
if (process.env.QA_LOAD_ENV !== "0") {
  loadEnv({ path: resolve(rootDir, ".env") });
}

// Экспортируем: тот же хелпер переиспользуют другие модули пакета (напр.
// `templates/registry.ts` — дефолт провайдера моделей `create_agent`), чтобы не
// плодить копии одной и той же логики чтения env с фолбэком.
export function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

/**
 * Числовой таймаут из env с нижней границей 1мс. Пусто/невалид/непозитив →
 * `fallback` (защита от опечатки, обнуляющей бюджет). Мс.
 *
 * @param name Имя env-переменной (например `QA_TIMEOUT_TEST`).
 * @param fallback Дефолт — историческое значение из тестов (поведение не меняем).
 * @returns Таймаут в миллисекундах (≥ 1).
 */
function timeoutEnv(name: string, fallback: number): number {
  return Math.max(1, Number(env(name, String(fallback))) || fallback);
}

// Активный профиль окружения: встроенный (по QA_ENV, default local) + env-оверрайды.
// Публичные экспорты ниже (urls, sessionCookieDomain, ...) собираются из профиля,
// поэтому прежние импорты в tests/ и src/ продолжают работать без правок.
export const profile: EnvProfile = resolveProfile(process.env);

export const urls = {
  web: profile.urls.web,
  admin: profile.urls.admin,
  telegram: profile.urls.telegram,
  api: profile.urls.api,
} as const;

export const sessionCookieDomain = profile.sessionCookieDomain;
export const sessionCookieName = profile.sessionCookieName;
// Пути/поля auth-flow шлюза (гость/OTP-логин) — см. `env/profiles.ts`
// (`AuthEndpoints`) и `auth/gateway.ts` (единственный потребитель).
export const authConfig = profile.authConfig;

export const auth = {
  accessToken: process.env.E2E_ACCESS_TOKEN?.trim() || "",
  userEmail: env("E2E_USER_EMAIL", "tester@maracuya.ru"),
  // Стратегия получения кода берётся из профиля (учтён QA_CODE_STRATEGY /
  // легаси E2E_CODE_STRATEGY). Тип расширен значениями 'hitl' и 'grafana';
  // codeRetriever обрабатывает неизвестные ему стратегии как «кода нет» (self-skip).
  codeStrategy: profile.codeRetrieval as
    "env" | "mongo" | "none" | "hitl" | "grafana",
  verificationCode: process.env.E2E_VERIFICATION_CODE?.trim() || "",
  mongoUri: process.env.E2E_MONGO_URI?.trim() || "",
  adminToken: process.env.E2E_ADMIN_TOKEN?.trim() || "",
  // Пароль для тарифных qa-tier-<plan>@maracuya.dev аккаунтов (сеются в Mongo
  // и логинятся паролем — см. global-setup.ts). Общий для всех 4 тарифов,
  // не секрет продакшена (аккаунты существуют только на dev/local).
  tierSeedPassword: env("E2E_TIER_SEED_PASSWORD", "Qa-Tier-Seed-2026!"),
} as const;

/**
 * Grafana/Loki-доступ для стратегии кода `grafana` (см. `auth.codeStrategy`
 * и `src/auth/grafana.ts`): вычитываем одноразовый код логина из логов
 * gateway через datasource-proxy Grafana, без доступа к Mongo/почте —
 * актуально там, где прямой Mongo недоступен (напр. прод, см.
 * `env/profiles.ts` — там `codeRetrieval` профиля `prod` остаётся `env` по
 * умолчанию, `grafana` включается точечным оверрайдом QA_CODE_STRATEGY).
 * Наша Grafana принимает HTTP Basic Auth напрямую на все API-эндпоинты (см.
 * CLAUDE.md, раздел «Доступ к логам» — проверено вживую), поэтому отдельного
 * cookie-логина не требуется.
 * `gatewayContainer` — значение лейбла `service_name` в Loki для gateway
 * (НЕ Docker `container`, несмотря на историческое имя переменной): прод —
 * суффикс `-ru` (`api-gateway-ru`), dev-стенд — суффикс `-dev`
 * (`api-gateway-dev`). `lokiDatasource` — uid датасорса Loki; пусто —
 * автоопределение по типу (общий uid для prod/dev см. в CLAUDE.md).
 */
export const grafana = {
  url: env("GRAFANA_URL", "https://grafana.maracuya.ru"),
  user: env("GRAFANA_USER", "admin"),
  password: process.env.GRAFANA_PASSWORD?.trim() || "",
  lokiDatasource: process.env.GRAFANA_LOKI_DS?.trim() || "",
  gatewayContainer: env("GRAFANA_GATEWAY_CONTAINER", "api-gateway-ru"),
  timeoutMs: Math.max(
    1000,
    Number(env("GRAFANA_CODE_TIMEOUT_MS", "45000")) || 45000,
  ),
  pollMs: Math.max(500, Number(env("GRAFANA_CODE_POLL_MS", "2500")) || 2500),
} as const;

/**
 * Точки подключения для сидинга (`src/seed/*`): Mongo шлюза и внутренний API
 * оплаты. Читаются напрямую из env (а не из `profile`), т.к. это секреты
 * стенда, а не часть публичного профиля URL/capability.
 */
export const seedTargets = {
  mongoUri: auth.mongoUri,
  gatewayUrl: urls.api,
  paymentInternalUrl: process.env.PAYMENT_INTERNAL_URL?.trim() || "",
  paymentServiceToken: process.env.PAYMENT_SERVICE_TOKEN?.trim() || "",
} as const;

/**
 * Фолбэк-сессии для платных тарифов: durable-значение cookie
 * `maracuya_session` заранее выданного аккаунта. Используется, только если
 * профиль НЕ умеет `internal-seeding` (напр. прод) — сидинг через Mongo там
 * недоступен. См. README о cookie-only ограничении (глобальный сетап всё
 * равно предпочитает internal-seeding, если он доступен).
 */
export const tierSessionEnv = {
  free: process.env.E2E_SESSION_FREE?.trim() || "",
  air: process.env.E2E_SESSION_AIR?.trim() || "",
  plus: process.env.E2E_SESSION_PLUS?.trim() || "",
  pro: process.env.E2E_SESSION_PRO?.trim() || "",
} as const;

/**
 * Локальные интеграционные сценарии (`tests-local/*`): гоняются ТОЛЬКО на полном
 * локальном стеке api-gateway (docker-контейнер Mongo шлюза, gateway :8000,
 * web :3000) — не против dev/prod. Секреты и специфичные для разработчика
 * значения (пароль Mongo, путь к тестовой папке, id тест-аккаунта) читаются из
 * env БЕЗ дефолтов: если не заданы — тест делает self-skip (см. `tests-local/*`),
 * а не использует чужой хардкод. Имена контейнера/эндпоинтов/почт — безопасные
 * дефолты локального стека (не секреты).
 */
export const localStack = {
  mongoContainer: env("E2E_LOCAL_MONGO_CONTAINER", "api-gateway-mongodb-dev"),
  mongoPassword: process.env.E2E_LOCAL_MONGO_PASSWORD?.trim() || "",
  gatewayUrl: env(
    "E2E_LOCAL_GATEWAY_URL",
    "http://127.0.0.1:8000/gateway/api/v1",
  ),
  webUrl: env("E2E_LOCAL_WEB_URL", "http://localhost:3000"),
  folderTestPath: process.env.E2E_LOCAL_TEST_FOLDER_PATH?.trim() || "",
  folderTestUserId: process.env.E2E_FOLDER_TEST_USER_ID?.trim() || "",
  folderTestEmail: env("E2E_FOLDER_TEST_EMAIL", "foldertest@maracuya.ru"),
  searchEmailA: env("E2E_SEARCH_TEST_EMAIL_A", "searchtest_a@maracuya.ru"),
  searchEmailB: env("E2E_SEARCH_TEST_EMAIL_B", "searchtest_b@maracuya.ru"),
} as const;

/**
 * Именованные таймауты Playwright и шаблонных шагов. ДЕФОЛТЫ = историческим
 * значениям, ранее захардкоженным в `playwright.config.ts` и
 * `src/templates/registry.ts` — поведение по умолчанию НЕ меняется, лишь
 * становится настраиваемым через env. Все значения — миллисекунды.
 *   - `test`       (`QA_TIMEOUT_TEST`=90000)       глобальный бюджет одного теста;
 *   - `action`     (`QA_TIMEOUT_ACTION`=15000)     `use.actionTimeout`;
 *   - `navigation` (`QA_TIMEOUT_NAV`=30000)        `use.navigationTimeout`;
 *   - `expect`     (`QA_TIMEOUT_EXPECT`=10000)     `expect.timeout` + короткие
 *                                                  подтверждения (тосты, скрытие
 *                                                  диалога, появление композера);
 *   - `element`    (`QA_TIMEOUT_ELEMENT`=15000)    видимость/текст/скрытие/URL/
 *                                                  количество элемента;
 *   - `chatReply`  (`QA_TIMEOUT_CHAT_REPLY`=60000) ожидание ответа/стрима ассистента;
 *   - `download`   (`QA_TIMEOUT_DOWNLOAD`=20000)   ожидание события скачивания
 *                                                  (а также OTP-шага/редиректа
 *                                                  входа — тот же 20с-бюджет);
 *   - `eval`       (`QA_TIMEOUT_EVAL`=15000)       бюджет шага `eval_js`
 *                                                  (`page.evaluate` не имеет
 *                                                  собственного timeout, в
 *                                                  отличие от локаторов).
 * Шаблонные шаги DSL могут точечно переопределить свой таймаут полем `timeoutMs`
 * (см. `@qa/catalog`); при пустом override берётся дефолт отсюда.
 */
export const timeouts = {
  test: timeoutEnv("QA_TIMEOUT_TEST", 90_000),
  action: timeoutEnv("QA_TIMEOUT_ACTION", 15_000),
  navigation: timeoutEnv("QA_TIMEOUT_NAV", 30_000),
  expect: timeoutEnv("QA_TIMEOUT_EXPECT", 10_000),
  element: timeoutEnv("QA_TIMEOUT_ELEMENT", 15_000),
  chatReply: timeoutEnv("QA_TIMEOUT_CHAT_REPLY", 60_000),
  download: timeoutEnv("QA_TIMEOUT_DOWNLOAD", 20_000),
  eval: timeoutEnv("QA_TIMEOUT_EVAL", 15_000),
} as const;

export const flags = {
  // E2E_ALLOW_CHAT не может обойти запрет QA_ALLOW_CREDIT_SPEND=0.
  allowChat: isChatAllowed(profile, process.env),
  ci: !!process.env.CI,
} as const;

// Where global-setup writes the storage-state files consumed by the projects.
export const authDir = resolve(
  rootDir,
  process.env.QA_AUTH_DIR?.trim() || ".auth",
);
export const storageState = {
  guest: resolve(authDir, "guest.json"),
  user: resolve(authDir, "user.json"),
  admin: resolve(authDir, "admin.json"),
  // Один файл на платный тариф — по образцу web-auth (см. tests/tiers/*,
  // playwright.config.ts projects web-free/air/plus/pro). global-setup ВСЕГДА
  // создаёт эти файлы (реальными или пустыми), чтобы проекты не падали на
  // отсутствующем storageState.
  tiers: {
    free: resolve(authDir, "tier-free.json"),
    air: resolve(authDir, "tier-air.json"),
    plus: resolve(authDir, "tier-plus.json"),
    pro: resolve(authDir, "tier-pro.json"),
  },
} as const;

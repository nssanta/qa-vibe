import type { Cookie } from "@playwright/test";

/**
 * Точки подключения сидинга к платформе.
 *
 * Все параметры передаются явно (модуль сознательно не импортирует `config.ts`),
 * чтобы сидинг оставался независимым от окружения и легко тестировался.
 *
 * @property mongoUri - строка подключения к MongoDB api-gateway (база `users_db`).
 *   Требуется только для функций из `mongoUsers.ts`.
 * @property gatewayUrl - базовый URL API-шлюза, уже включающий префикс
 *   `/gateway/api/v1` (например `https://api.maracuya.ru/gateway/api/v1`).
 *   К нему дописывается `/users/login` и т.п.
 * @property paymentInternalUrl - базовый URL внутреннего API payment-service
 *   (например `http://localhost:8015`). Требуется для `credits.ts`.
 * @property paymentServiceToken - значение заголовка `X-Service-Token` для
 *   внутренних вызовов payment-service.
 */
export interface SeedTargets {
  mongoUri?: string;
  gatewayUrl: string;
  paymentInternalUrl?: string;
  paymentServiceToken?: string;
}

/**
 * Интерфейс хешера пароля.
 *
 * Шлюз (api-gateway) хранит пароль как bcrypt-хеш
 * (`golang.org/x/crypto/bcrypt`, `bcrypt.DefaultCost`). В stdlib Node нет
 * bcrypt, поэтому сидинг не хеширует пароль сам: вызывающий передаёт либо
 * готовый `passwordHash`, либо реализацию `PasswordHasher` (например обёртку
 * над `bcryptjs`).
 */
export interface PasswordHasher {
  /**
   * Возвращает bcrypt-совместимый хеш переданного пароля.
   *
   * @param plain - пароль в открытом виде.
   * @returns Хеш пароля (строка) синхронно или через промис.
   */
  hash(plain: string): Promise<string> | string;
}

/**
 * Входные данные для создания предверифицированного пользователя.
 *
 * @property email - адрес (он же логин и ключ upsert).
 * @property password - пароль в открытом виде (нужен, если задан `hasher`).
 * @property name - необязательное имя. ВНИМАНИЕ: в схеме users_db.users
 *   (см. api-gateway/internal/domain/user.go) поля имени нет — Go-эталон его не
 *   пишет. Поле добавляется в документ ТОЛЬКО если явно передано; по умолчанию
 *   опускается, чтобы документ был неотличим от создаваемого Go-хелпером.
 * @property passwordHash - готовый bcrypt-хеш; если задан, `password`/`hasher`
 *   не используются.
 * @property hasher - хешер, которым будет захеширован `password`, если
 *   `passwordHash` не задан.
 */
export interface SeedUserInput {
  email: string;
  password: string;
  name?: string;
  passwordHash?: string;
  hasher?: PasswordHasher;
}

/**
 * Результат создания пользователя.
 *
 * @property userId - hex-представление ObjectID документа users_db.users.
 */
export interface SeededUserResult {
  userId: string;
}

/**
 * Результат пополнения баланса.
 *
 * @property operationId - идемпотентный идентификатор операции, отправленный в
 *   payment-service.
 * @property currency - валюта пополнения.
 * @property status - HTTP-статус ответа payment-service.
 */
export interface CreditResult {
  operationId: string;
  currency: string;
  status: number;
}

/**
 * Результат логина по паролю.
 *
 * @property token - непрозрачный access-токен шлюза (он же значение
 *   session-cookie).
 * @property cookies - разобранные `Set-Cookie` в формате Playwright.
 * @property userId - id пользователя из тела ответа (если шлюз его вернул).
 */
export interface LoginResult {
  token: string;
  cookies: Cookie[];
  userId?: string;
}

/**
 * Результат принудительного выставления подписки (см. `subscription.ts`).
 * Поля — camelCase-проекция ответа payment-service (JSON там snake_case:
 * `plan`, `status`, `current_period_end`), 1-в-1 с Go-эталоном SubscriptionResult
 * (api-gateway/internal/service/admin_service.go:838-844).
 *
 * @property plan - тариф, подтверждённый payment-service.
 * @property status - статус подписки (например `active`), если сервис его вернул.
 * @property currentPeriodEnd - дата окончания периода (ISO-строка), если сервис её вернул.
 */
export interface SubscriptionResult {
  plan: string;
  status?: string;
  currentPeriodEnd?: string;
}

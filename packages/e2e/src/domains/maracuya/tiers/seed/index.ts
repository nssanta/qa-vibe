// maracuya-доменное — не ядро; для другого продукта — свой domain-пакет.
//
// Перенесено из `src/seed/*` без изменения логики (задача #46, орг. изоляция
// maracuya-специфики от ядра e2e-пакета): схема users_db, эндпоинты
// payment-service и валюты (GT/RUB) ниже завязаны на конкретный бэкенд
// платформы maracuya (api-gateway), поэтому это доменный, а не общий (core) код.

/**
 * Сидинг-модуль для e2e: создание предверифицированных пользователей в Mongo
 * шлюза, пополнение баланса через payment-service и логин по паролю.
 * Повторяет поведение Go-хелперов из
 * api-gateway/test/integration/e2e_helpers_test.go.
 */
export type {
  SeedTargets,
  SeedUserInput,
  SeededUserResult,
  PasswordHasher,
  CreditResult,
  LoginResult,
  SubscriptionResult,
} from "./types";

export {
  buildUserDocument,
  seedVerifiedUser,
  readVerificationCode,
  deleteUserByEmail,
  closeSeedConnections,
} from "./mongoUsers";
export type { UserDocument } from "./mongoUsers";

export {
  buildCreditBody,
  creditErrorMessage,
  creditBalance,
  seedBalance,
  SEED_CURRENCIES,
} from "./credits";
export type { CreditBody } from "./credits";

export { loginWithPassword, parseSetCookie } from "./login";

export { bcryptHasher } from "./bcryptHasher";

export {
  buildSetSubscriptionBody,
  setSubscriptionErrorMessage,
  setSubscription,
} from "./subscription";
export type { SetSubscriptionBody } from "./subscription";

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

import bcrypt from "bcryptjs";
import type { PasswordHasher } from "./types";

/**
 * Реализация {@link PasswordHasher} поверх `bcryptjs`.
 *
 * api-gateway хранит пароли как bcrypt-хеши (`golang.org/x/crypto/bcrypt`,
 * `bcrypt.DefaultCost` = 10) — `bcryptjs` генерирует совместимые хеши
 * (формат `$2b$`), логин через `POST /users/login` их принимает.
 */
export const bcryptHasher: PasswordHasher = {
  /**
   * Хеширует пароль bcrypt-ом с cost=10 (эквивалент bcrypt.DefaultCost в Go).
   *
   * @param plain Пароль в открытом виде.
   * @returns Bcrypt-хеш.
   */
  hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, 10);
  },
};

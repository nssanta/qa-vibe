import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { authDir, profile } from "./config";
import type { EnvCapability } from "./env";
import { PAID_TIERS, type PaidTier } from "./domains/maracuya/tiers";

export interface Capabilities {
  guestOk: boolean;
  userAuth: boolean;
  adminAuth: boolean;
  /** Доступность предсеянной сессии по каждому платному тарифу (см. tests/tiers). */
  tiers: Record<PaidTier, boolean>;
  notes: string[];
}

/** Пустой снимок tier-доступности — все тарифы недоступны. */
function emptyTiers(): Record<PaidTier, boolean> {
  return Object.fromEntries(PAID_TIERS.map((t) => [t, false])) as Record<
    PaidTier,
    boolean
  >;
}

/**
 * Прочитать снимок доступности аутентификации, записанный global-setup.
 *
 * @returns Снимок capabilities (guest/user/admin/tiers) либо пустой снимок,
 *   если файл ещё не создан или нечитаем.
 */
export function capabilities(): Capabilities {
  try {
    const parsed = JSON.parse(
      readFileSync(resolve(authDir, "capabilities.json"), "utf8"),
    ) as Partial<Capabilities>;
    return {
      guestOk: parsed.guestOk ?? false,
      userAuth: parsed.userAuth ?? false,
      adminAuth: parsed.adminAuth ?? false,
      tiers: parsed.tiers ?? emptyTiers(),
      notes: parsed.notes ?? [],
    };
  } catch {
    return {
      guestOk: false,
      userAuth: false,
      adminAuth: false,
      tiers: emptyTiers(),
      notes: [],
    };
  }
}

/**
 * Проверить, есть ли у активного профиля окружения указанная возможность.
 *
 * @param cap Проверяемая capability стенда.
 * @returns `true`, если capability присутствует в активном профиле.
 */
export function hasEnvCapability(cap: EnvCapability): boolean {
  return profile.capabilities.includes(cap);
}

/**
 * Сигнатура функции-скипа. Совместима с `test.skip(condition, reason)` из
 * Playwright, но модуль не тянет `@playwright/test` — вызывающий передаёт функцию.
 */
export type SkipFn = (condition: boolean, reason: string) => void;

/**
 * Универсальный self-skip теста по отсутствию capability у активного профиля.
 *
 * Вызывает переданную `skip`-функцию с условием «capability отсутствует» и
 * понятной причиной. Не импортирует Playwright, чтобы оставаться пригодным для
 * юнит-окружения — передайте сюда `test.skip` (или любой аналог).
 *
 * @param skip Функция скипа вида `(condition, reason) => void` (напр. `test.skip`).
 * @param cap Требуемая capability стенда.
 * @param why Опциональное пояснение, зачем capability нужна (попадёт в причину).
 */
export function requireEnvCapability(
  skip: SkipFn,
  cap: EnvCapability,
  why?: string,
): void {
  const has = hasEnvCapability(cap);
  const reason = why
    ? `нужна capability '${cap}' (профиль '${profile.name}'): ${why}`
    : `нужна capability '${cap}' — отсутствует в профиле '${profile.name}'`;
  skip(!has, reason);
}

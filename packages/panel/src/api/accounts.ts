import { apiFetch } from "../api";

/**
 * API-модуль раздела «Аккаунты» (vault): аккаунты и сохранённые сессии Playwright.
 *
 * ВНИМАНИЕ: часть бэк-эндпоинтов может отвечать 404/501, пока бэкенд-агент их
 * не реализует (напр. PATCH /vault/sessions/:id/invalidate). Вызывающий код
 * должен трактовать 404/501 как «модуль ещё не готов» (как HitlSection — 404).
 */

/** Роль аккаунта в тестах. */
export type VaultRole = "user" | "admin";

/** Опции роли для select в форме добавления/правки аккаунта. */
export const ROLE_OPTIONS: { value: VaultRole; label: string }[] = [
  { value: "user", label: "user — обычный пользователь" },
  { value: "admin", label: "admin — администратор" },
];

/** Аккаунт vault с замаскированным секретом (ответ GET /vault/accounts). */
export interface VaultAccount {
  env: string;
  role: VaultRole;
  email: string;
  /** Маска пароля или null, если пароль не задан. */
  secretMask: string | null;
  note?: string;
  updatedAt: string;
}

/**
 * Составной ключ аккаунта (env+role+email — так он уникален на бэке).
 * У VaultAccount нет собственного `id`, поэтому этим ключом идентифицируем
 * запись в UI (React key, значение AccountPicker/useSelectedAccount и т.п.).
 */
export function accountKey(a: {
  env: string;
  role: VaultRole;
  email: string;
}): string {
  return `${a.env}::${a.role}::${a.email}`;
}

/** Метаданные сохранённой сессии (ответ GET /vault/sessions). */
export interface VaultSession {
  id: string;
  env: string;
  role: VaultRole;
  email: string;
  createdAt: string;
  lastOkAt?: string;
  invalid?: boolean;
}

/** GET /vault/accounts — список аккаунтов с масками секретов. */
export function listAccounts(
  signal?: AbortSignal,
): Promise<{ accounts: VaultAccount[] }> {
  return apiFetch<{ accounts: VaultAccount[] }>("/vault/accounts", { signal });
}

/**
 * PUT /vault/accounts — создать/обновить аккаунт (upsert по env+role+email).
 * Пароль (secret) обновляется, только если передан.
 */
export function upsertAccount(body: {
  env: string;
  role: VaultRole;
  email: string;
  secret?: string;
  note?: string;
}): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>("/vault/accounts", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/** GET /vault/sessions — метаданные всех сессий (без содержимого storageState). */
export function listSessions(
  signal?: AbortSignal,
): Promise<{ sessions: VaultSession[] }> {
  return apiFetch<{ sessions: VaultSession[] }>("/vault/sessions", { signal });
}

/** DELETE /vault/sessions/:id — удалить сессию. */
export function deleteSession(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/vault/sessions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * PATCH /vault/sessions/:id/invalidate — пометить сессию невалидной (протухла).
 *
 * Эндпоинт может отвечать 404/501, пока бэкенд-агент его не смонтирует.
 */
export function invalidateSession(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/vault/sessions/${encodeURIComponent(id)}/invalidate`,
    { method: "PATCH" },
  );
}

/**
 * DELETE /vault/accounts — удалить аккаунт (по составному ключу env+role+email).
 *
 * ⚠️ НАХОДКА: на момент написания на бэке (packages/control/src/http/api.ts)
 * смонтированы только GET и PUT /vault/accounts — маршрута DELETE там нет
 * вовсе (в отличие от /vault/sessions, где DELETE уже есть). Контракт ниже —
 * ПРЕДПОЛОЖЕНИЕ (тело как у PUT, без secret/note), сделанное по аналогии,
 * т.к. задача требует кнопку «удалить» и у аккаунта в UI. Как и
 * invalidateSession, 404/501 трактуется вызывающим кодом как «бэк ещё не
 * готов» — но это стоит сверить с бэкенд-агентом и при необходимости
 * поправить путь/метод под реальный контракт, когда он появится.
 */
export function deleteAccount(body: {
  env: string;
  role: VaultRole;
  email: string;
}): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>("/vault/accounts", {
    method: "DELETE",
    body: JSON.stringify(body),
  });
}

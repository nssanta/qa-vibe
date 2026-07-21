import { Router } from "express";
import type { Vault } from "../../vault/vault.js";

/**
 * Доп. ручки vault, отсутствующие в основном api.ts.
 *
 * Основной CRUD (list/upsert аккаунтов, list/save/delete сессий) уже есть в
 * api.ts — здесь только пометка сессии невалидной (протухла), без дублирования.
 *
 * @param deps vault.
 * @returns Router с ручкой PATCH /vault/sessions/:id/invalidate.
 */
export function accountsRouter(deps: { vault: Vault }): Router {
  const r = Router();

  // Пометить сессию невалидной (протухла) — раннер её больше не выберет.
  r.patch("/vault/sessions/:id/invalidate", async (req, res) => {
    const ok = await deps.vault.markSessionInvalid(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Удалить аккаунт по env+role+email (тело запроса). Основной CRUD аккаунтов
  // (GET/PUT /vault/accounts) — в api.ts; здесь только удаление, которого там нет.
  r.delete("/vault/accounts", async (req, res) => {
    const { env, role, email } = req.body as {
      env?: string;
      role?: string;
      email?: string;
    };
    if (!env || !email || (role !== "user" && role !== "admin")) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    const ok = await deps.vault.deleteAccount(env, role, email);
    res.status(ok ? 200 : 404).json({ ok });
  });

  return r;
}

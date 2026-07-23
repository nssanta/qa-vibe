import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { Vault } from "../../vault/vault.js";

/**
 * Доп. ручки vault, отсутствующие в основном api.ts.
 *
 * Основной CRUD (list/upsert аккаунтов, list/save/delete сессий) уже есть в
 * api.ts — здесь: пометка сессии невалидной (протухла), удаление аккаунта и
 * копирование аккаунта (+ его сессий) в ДРУГОЙ проект (задача #18
 * copy-to-project, см. Vault.copyAccountToProject).
 *
 * @param deps vault + store (для проверки существования целевого проекта copy).
 * @returns Router.
 */
export function accountsRouter(deps: { vault: Vault; store: Store }): Router {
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

  // Копирование аккаунта (+ его сессий) в ДРУГОЙ проект — «поделиться без
  // общего пула» (решение владельца, задача #18 copy-to-project): проекты
  // изолированы (свой набор аккаунтов на целевой стенд), но явное копирование
  // между ними разрешено отдельным действием.
  r.post("/vault/accounts/:id/copy", async (req, res) => {
    const { toProjectId } = req.body as { toProjectId?: string };
    if (!toProjectId || !ObjectId.isValid(toProjectId)) {
      res
        .status(400)
        .json({ error: "toProjectId обязателен и должен быть валидным id" });
      return;
    }
    const targetProject = await deps.store.projects.findOne({
      _id: new ObjectId(toProjectId),
    });
    if (!targetProject) {
      res.status(404).json({ error: "целевой проект не найден" });
      return;
    }
    const result = await deps.vault.copyAccountToProject(
      req.params.id,
      toProjectId,
    );
    if (!result.ok) {
      res
        .status(result.error === "conflict" ? 409 : 404)
        .json({ error: result.error });
      return;
    }
    res.status(201).json({
      accountId: result.accountId,
      copiedSessions: result.copiedSessions,
    });
  });

  return r;
}

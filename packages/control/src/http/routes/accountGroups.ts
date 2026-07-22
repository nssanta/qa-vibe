import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { AccountGroupDoc, VaultRole } from "../../store/types.js";

/** Допустимые роли аккаунтов (валидация тела POST /account-groups/move). */
const VAULT_ROLES = ["user", "admin"] as const;

/**
 * Папки (группы) тестовых аккаунтов менеджера сессий + перемещение аккаунта
 * между папками. По образцу {@link catalogGroupsRouter} (см. catalogGroups.ts).
 *
 * Модель: папка — запись в `account_groups` (свободное имя, уникальное).
 * Принадлежность аккаунта — поле `VaultAccountDoc.groupId` (id папки строкой);
 * пустой/отсутствующий groupId = корень (без папки).
 *
 * @param deps store (accountGroups + vaultAccounts).
 * @returns Router с ручками /account-groups*.
 */
export function accountGroupsRouter(deps: { store: Store }): Router {
  const r = Router();

  // ── CRUD папок ──────────────────────────────────────────────────────────
  r.get("/account-groups", async (_req, res) => {
    const groups = await deps.store.accountGroups
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ groups });
  });

  r.post("/account-groups", async (req, res) => {
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    // Уникальность по name (в БД unique-индекс) — проверяем заранее, чтобы
    // отдать 409 вместо 500 при дубле.
    if (await deps.store.accountGroups.findOne({ name: trimmed })) {
      res.status(409).json({ error: "группа с таким name уже существует" });
      return;
    }
    const doc: AccountGroupDoc = {
      name: trimmed,
      ...(note ? { note } : {}),
      createdAt: new Date(),
    };
    const result = await deps.store.accountGroups.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ group: doc });
  });

  r.put("/account-groups/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    const existing = await deps.store.accountGroups.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    // Конфликт имени с ДРУГОЙ группой.
    const clash = await deps.store.accountGroups.findOne({ name: trimmed });
    if (clash && String(clash._id) !== String(_id)) {
      res.status(409).json({ error: "группа с таким name уже существует" });
      return;
    }
    await deps.store.accountGroups.updateOne(
      { _id },
      { $set: { name: trimmed, note: note ?? "" } },
    );
    const updated = await deps.store.accountGroups.findOne({ _id });
    res.json({ group: updated });
  });

  r.delete("/account-groups/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const result = await deps.store.accountGroups.deleteOne({
      _id: new ObjectId(req.params.id),
    });
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  // ── Перемещение аккаунта в папку ──────────────────────────────────────────
  r.post("/account-groups/move", async (req, res) => {
    const { env, role, email, groupId } = req.body as {
      env?: string;
      role?: string;
      email?: string;
      /** Id целевой папки; пусто/null/отсутствует ⇒ возврат в корень. */
      groupId?: string | null;
    };
    if (
      !env ||
      !email ||
      !(VAULT_ROLES as readonly string[]).includes(role ?? "")
    ) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    // Резолвим целевую папку: непустой groupId должен существовать в
    // account_groups; иначе (null/пусто) — корень (groupId="").
    let target = "";
    if (typeof groupId === "string" && groupId.trim() !== "") {
      if (!ObjectId.isValid(groupId)) {
        res.status(400).json({ error: "невалидный groupId" });
        return;
      }
      const group = await deps.store.accountGroups.findOne({
        _id: new ObjectId(groupId),
      });
      if (!group) {
        res.status(404).json({ error: "group not found" });
        return;
      }
      target = String(group._id);
    }
    const result = await deps.store.vaultAccounts.updateOne(
      { env, role: role as VaultRole, email },
      { $set: { groupId: target, updatedAt: new Date() } },
    );
    if (result.matchedCount === 0) {
      res.status(404).json({ error: "account not found" });
      return;
    }
    res.json({ ok: true, env, role, email, groupId: target || null });
  });

  return r;
}

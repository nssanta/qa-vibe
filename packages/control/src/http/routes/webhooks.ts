import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { WebhookDoc } from "../../store/types.js";
import { RUN_FINISHED } from "../../webhooks/sender.js";

/** Тело создания/обновления подписки вебхука. */
interface WebhookInput {
  url?: string;
  events?: unknown;
  secret?: string;
  enabled?: boolean;
}

/**
 * Валидирует и нормализует тело подписки.
 *
 * @param body Сырое тело запроса.
 * @returns Нормализованные поля либо строка-ошибка.
 */
function validateInput(
  body: WebhookInput,
):
  | { error: string }
  | { url: string; events: string[]; secret?: string; enabled: boolean } {
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!/^https?:\/\//.test(url)) {
    return { error: "url обязателен и должен начинаться с http(s)://" };
  }
  const events = Array.isArray(body.events)
    ? body.events.filter(
        (e): e is string => typeof e === "string" && e.trim() !== "",
      )
    : [RUN_FINISHED];
  return {
    url,
    events: events.length > 0 ? events : [RUN_FINISHED],
    ...(body.secret ? { secret: body.secret } : {}),
    enabled: body.enabled !== false,
  };
}

/**
 * CRUD подписок вебхуков (`/webhooks`). Доставку выполняет WebhookSender из
 * server.ts (по событию run.finished) — здесь только управление подписками.
 *
 * @param deps store.
 * @returns Router с ручками /webhooks.
 */
export function webhooksRouter(deps: { store: Store }): Router {
  const r = Router();

  r.get("/webhooks", async (_req, res) => {
    const webhooks = await deps.store.webhooks
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ webhooks });
  });

  r.post("/webhooks", async (req, res) => {
    const parsed = validateInput(req.body as WebhookInput);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const doc: WebhookDoc = { ...parsed, createdAt: new Date() };
    const result = await deps.store.webhooks.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ webhook: doc });
  });

  r.put("/webhooks/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.webhooks.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "webhook not found" });
      return;
    }
    const parsed = validateInput(req.body as WebhookInput);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    await deps.store.webhooks.updateOne(
      { _id },
      {
        $set: {
          url: parsed.url,
          events: parsed.events,
          secret: parsed.secret ?? "",
          enabled: parsed.enabled,
        },
      },
    );
    const updated = await deps.store.webhooks.findOne({ _id });
    res.json({ webhook: updated });
  });

  r.delete("/webhooks/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const result = await deps.store.webhooks.deleteOne({
      _id: new ObjectId(req.params.id),
    });
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

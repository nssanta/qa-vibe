import { Router } from "express";
import { ObjectId } from "mongodb";
import cron from "node-cron";
import type { Store } from "../../store/mongo.js";
import type { ScheduleDoc, RunBrowserState } from "../../store/types.js";
import type { ScheduleManager } from "../../schedules/manager.js";

/** Тело создания/обновления расписания. */
interface ScheduleInput {
  name?: string;
  cron?: string;
  suite?: string;
  env?: string;
  scenarios?: unknown;
  accountId?: string;
  browserState?: RunBrowserState;
  enabled?: boolean;
  webhookUrl?: string;
}

/**
 * Валидирует и нормализует тело расписания.
 *
 * @param body Сырое тело запроса.
 * @returns Нормализованные поля либо строка-ошибка валидации.
 */
function validateInput(body: ScheduleInput):
  | { error: string }
  | {
      name: string;
      cron: string;
      env: string;
      suite?: string;
      scenarios?: string[];
      accountId?: string;
      browserState?: RunBrowserState;
      enabled: boolean;
      webhookUrl?: string;
    } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return { error: "name обязателен" };
  if (typeof body.cron !== "string" || !cron.validate(body.cron)) {
    return { error: "cron обязателен и должен быть валидным cron-выражением" };
  }
  const env = typeof body.env === "string" ? body.env.trim() : "";
  if (!env) return { error: "env обязателен" };
  const scenarios = Array.isArray(body.scenarios)
    ? body.scenarios.filter(
        (s): s is string => typeof s === "string" && s.trim() !== "",
      )
    : [];
  const suite = typeof body.suite === "string" ? body.suite.trim() : "";
  if (!suite && scenarios.length === 0) {
    return { error: "нужен suite или непустой список scenarios" };
  }
  return {
    name,
    cron: body.cron,
    env,
    ...(suite ? { suite } : {}),
    ...(scenarios.length > 0 ? { scenarios } : {}),
    ...(body.accountId ? { accountId: body.accountId } : {}),
    ...(body.browserState ? { browserState: body.browserState } : {}),
    enabled: body.enabled !== false,
    ...(body.webhookUrl ? { webhookUrl: body.webhookUrl } : {}),
  };
}

/**
 * CRUD расписаний автозапуска прогонов (`/schedules`).
 *
 * После любой мутации перерегистрирует расписание в переданном
 * {@link ScheduleManager} (если он задан) — так cron-задачи всегда в синхроне с
 * БД без рестарта сервиса.
 *
 * @param deps store + опциональный менеджер крона.
 * @returns Router с ручками /schedules.
 */
export function schedulesRouter(deps: {
  store: Store;
  scheduleManager?: ScheduleManager;
}): Router {
  const r = Router();

  r.get("/schedules", async (_req, res) => {
    const schedules = await deps.store.schedules
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ schedules });
  });

  r.post("/schedules", async (req, res) => {
    const parsed = validateInput(req.body as ScheduleInput);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const now = new Date();
    const doc: ScheduleDoc = { ...parsed, createdAt: now, updatedAt: now };
    const result = await deps.store.schedules.insertOne(doc);
    doc._id = result.insertedId;
    deps.scheduleManager?.register(doc);
    res.status(201).json({ schedule: doc });
  });

  r.put("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.schedules.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "schedule not found" });
      return;
    }
    // PUT — частичное обновление: мержим присланные поля ПОВЕРХ существующего
    // документа, а не заменяем целиком. Без этого быстрый тумблер enabled (шлёт
    // только `{enabled}`) всегда валился бы на «name обязателен», а правка через
    // форму (которая не знает про scenarios/accountId/browserState) молча
    // затирала бы эти поля дефолтами.
    const body = (req.body ?? {}) as ScheduleInput;
    const merged: ScheduleInput = {
      name: body.name ?? existing.name,
      cron: body.cron ?? existing.cron,
      suite: body.suite ?? existing.suite,
      env: body.env ?? existing.env,
      scenarios: body.scenarios ?? existing.scenarios,
      accountId: body.accountId ?? existing.accountId,
      browserState: body.browserState ?? existing.browserState,
      enabled: body.enabled ?? existing.enabled,
      webhookUrl: body.webhookUrl ?? existing.webhookUrl,
    };
    const parsed = validateInput(merged);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    await deps.store.schedules.updateOne(
      { _id },
      {
        $set: {
          name: parsed.name,
          cron: parsed.cron,
          env: parsed.env,
          suite: parsed.suite ?? "",
          scenarios: parsed.scenarios ?? [],
          accountId: parsed.accountId ?? "",
          browserState: parsed.browserState ?? {},
          enabled: parsed.enabled,
          webhookUrl: parsed.webhookUrl ?? "",
          updatedAt: new Date(),
        },
      },
    );
    const updated = await deps.store.schedules.findOne({ _id });
    // Перерегистрируем (снимет старую задачу, поставит новую, если enabled).
    if (updated) deps.scheduleManager?.register(updated);
    res.json({ schedule: updated });
  });

  r.delete("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const result = await deps.store.schedules.deleteOne({ _id });
    deps.scheduleManager?.unregister(String(_id));
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

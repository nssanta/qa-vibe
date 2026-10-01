import { Router } from "express";
import type { UpdateFilter } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type {
  BrowserProfileDoc,
  RunNetworkProfile,
} from "../../store/types.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
} from "../../store/projects.js";
import { validateNetwork } from "./scenarioGroups.js";

/** Слаг профиля: латиница/цифры/дефис (тот же формат, что и у наборов сценариев). */
const SLUG_RE = /^[a-z0-9-]+$/;

/** Допустимые движки браузера (см. `QA_BROWSER_ENGINE` в e2e/playwright.config.ts). */
const BROWSER_ENGINES = ["chromium", "firefox", "webkit"] as const;

/**
 * Фильтр «профиль `name` в СКОУПЕ активного проекта» — по образцу
 * `scopedGroupFilter` в scenarioGroups.ts (см. код-ревью FIX4): резолв по
 * одному только name небезопасен при compound-уникальности (name, projectId) —
 * можно было бы задеть одноимённый профиль ЧУЖОГО проекта.
 *
 * @param store Store.
 * @param name  Слаг профиля (`BrowserProfileDoc.name`).
 */
async function scopedProfileFilter(
  store: Store,
  name: string,
): Promise<Record<string, unknown>> {
  return { name, ...(await activeProjectListFilter(store)) };
}

/** Тело POST/PUT профиля браузера (без `name` — он отдельно валидируется/неизменяем). */
interface BrowserProfileBody {
  title?: string;
  engine?: string;
  channel?: string;
  device?: string;
  viewport?: { width: number; height: number };
  network?: RunNetworkProfile;
  clearCache?: boolean;
  clearCookies?: boolean;
}

/** Редактируемые (опциональные) поля профиля — общий список для PUT ($set/$unset). */
const OPTIONAL_PROFILE_FIELDS: readonly (keyof BrowserProfileBody)[] = [
  "engine",
  "channel",
  "device",
  "viewport",
  "network",
  "clearCache",
  "clearCookies",
];

/**
 * Валидирует `viewport` профиля: объект `{width,height}` положительными
 * целыми числами (пикселями).
 *
 * @param value Сырое значение `viewport` из тела запроса.
 * @returns Текст ошибки или null, если валидно (в т.ч. если поле не задано).
 */
function validateViewport(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "viewport должен быть объектом {width,height}";
  }
  const o = value as Record<string, unknown>;
  for (const k of ["width", "height"] as const) {
    const v = o[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
      return `viewport.${k} должен быть положительным целым числом`;
    }
  }
  return null;
}

/**
 * Валидирует тело POST/PUT профиля браузера: `title` обязателен, остальные
 * поля опциональны (профиль переопределяет только заданные — см.
 * {@link BrowserProfileDoc}).
 *
 * @param body Тело запроса.
 * @returns Текст ошибки или null, если валидно.
 */
function validateProfileBody(body: BrowserProfileBody): string | null {
  if (typeof body.title !== "string" || body.title.trim() === "") {
    return "title обязателен";
  }
  if (
    body.engine !== undefined &&
    !(BROWSER_ENGINES as readonly string[]).includes(body.engine)
  ) {
    return `engine должен быть одним из ${BROWSER_ENGINES.join(", ")}`;
  }
  if (
    body.channel !== undefined &&
    (typeof body.channel !== "string" || body.channel.trim() === "")
  ) {
    return "channel должен быть непустой строкой";
  }
  if (
    body.device !== undefined &&
    (typeof body.device !== "string" || body.device.trim() === "")
  ) {
    return "device должен быть непустой строкой";
  }
  const viewportErr = validateViewport(body.viewport);
  if (viewportErr) return viewportErr;
  if (body.network !== undefined) {
    const err = validateNetwork(body.network);
    if (err) return err;
  }
  if (body.clearCache !== undefined && typeof body.clearCache !== "boolean") {
    return "clearCache должен быть boolean";
  }
  if (
    body.clearCookies !== undefined &&
    typeof body.clearCookies !== "boolean"
  ) {
    return "clearCookies должен быть boolean";
  }
  return null;
}

/**
 * CRUD именованных профилей браузера («Профили браузера», задача #31) —
 * переиспользуемые пресеты `RunBrowserState`-полей (viewport/engine/channel/
 * device/network/clearCache/clearCookies), на которые прогон может сослаться
 * по имени (`RunDoc.browserProfile`, см. runner/runner.ts `enqueue`).
 *
 * По образцу {@link scenarioGroupsRouter} (см. scenarioGroups.ts): слаг-имя
 * уникально В СКОУПЕ активного проекта (compound-индекс `name+projectId`, см.
 * store/mongo.ts), резолв PUT/DELETE — тоже в этом скоупе (см. код-ревью FIX4).
 *
 * @param deps store.
 * @returns Router с ручками /browser-profiles*.
 */
export function browserProfilesRouter(deps: { store: Store }): Router {
  const r = Router();

  r.get("/browser-profiles", async (_req, res) => {
    const scopeFilter = await activeProjectListFilter(deps.store);
    const profiles = await deps.store.browserProfiles
      .find(scopeFilter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ profiles });
  });

  r.post("/browser-profiles", async (req, res) => {
    const { name, ...rest } = req.body as {
      name?: string;
    } & BrowserProfileBody;
    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!SLUG_RE.test(trimmedName)) {
      res
        .status(400)
        .json({ error: "name должен быть слагом вида [a-z0-9-]+" });
      return;
    }
    const bodyErr = validateProfileBody(rest);
    if (bodyErr) {
      res.status(400).json({ error: bodyErr });
      return;
    }
    // Дуп-чек — В СКОУПЕ активного проекта (см. код-ревью FIX4): имя уникально
    // только в рамках проекта (compound-индекс name+projectId).
    if (
      await deps.store.browserProfiles.findOne(
        await scopedProfileFilter(deps.store, trimmedName),
      )
    ) {
      res.status(409).json({ error: "профиль с таким name уже существует" });
      return;
    }
    const now = new Date();
    const doc: BrowserProfileDoc = {
      name: trimmedName,
      title: rest.title!.trim(),
      ...(rest.engine
        ? { engine: rest.engine as BrowserProfileDoc["engine"] }
        : {}),
      ...(rest.channel ? { channel: rest.channel } : {}),
      ...(rest.device ? { device: rest.device } : {}),
      ...(rest.viewport ? { viewport: rest.viewport } : {}),
      ...(rest.network !== undefined ? { network: rest.network } : {}),
      ...(rest.clearCache !== undefined ? { clearCache: rest.clearCache } : {}),
      ...(rest.clearCookies !== undefined
        ? { clearCookies: rest.clearCookies }
        : {}),
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    const result = await deps.store.browserProfiles.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ profile: doc });
  });

  r.put("/browser-profiles/:name", async (req, res) => {
    // Резолв — В СКОУПЕ активного проекта (см. код-ревью FIX4), см. PUT /groups/:name.
    const scoped = await scopedProfileFilter(deps.store, req.params.name);
    const existing = await deps.store.browserProfiles.findOne(scoped);
    if (!existing) {
      res.status(404).json({ error: "profile not found" });
      return;
    }
    const body = req.body as BrowserProfileBody;
    const bodyErr = validateProfileBody(body);
    if (bodyErr) {
      res.status(400).json({ error: bodyErr });
      return;
    }
    // Полная замена редактируемых полей (как PUT /groups/:name у наборов
    // сценариев): заданные поля — $set, отсутствующие в теле — $unset (профиль
    // переопределяет РОВНО то, что прислано в этом PUT, не смешивая со старым).
    const set: Record<string, unknown> = {
      title: body.title!.trim(),
      updatedAt: new Date(),
    };
    const unset: Record<string, ""> = {};
    for (const field of OPTIONAL_PROFILE_FIELDS) {
      if (body[field] !== undefined) set[field] = body[field];
      else unset[field] = "";
    }
    const update: UpdateFilter<BrowserProfileDoc> = {
      $set: set,
      ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
    };
    await deps.store.browserProfiles.updateOne(scoped, update);
    const updated = await deps.store.browserProfiles.findOne(scoped);
    res.json({ profile: updated });
  });

  r.delete("/browser-profiles/:name", async (req, res) => {
    // Удаление — В СКОУПЕ активного проекта (см. код-ревью FIX4).
    const scoped = await scopedProfileFilter(deps.store, req.params.name);
    const result = await deps.store.browserProfiles.deleteOne(scoped);
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

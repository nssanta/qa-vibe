import { ObjectId } from "mongodb";

/**
 * Лёгкий in-memory мок коллекции Mongo для юнит-тестов (БЕЗ реального Mongo).
 * Поддерживает подмножество операций, используемых брокером HITL, vault и
 * журналом шагов прогонов: insertOne / insertMany / findOne /
 * find(+sort/limit/toArray/next) / updateOne / updateMany / findOneAndUpdate
 * (с upsert и $setOnInsert) / deleteOne.
 *
 * Операторы фильтра: равенство, сравнение с ObjectId, `$lte`, `$lt`, `$gt`,
 * `$ne`, `$in`, `$exists`. Ключи фильтра — dot-notation (напр. `"payload.error"`).
 */

/** Обобщённый документ мока. */
export type Doc = { _id?: ObjectId } & Record<string, unknown>;

type PushSpec = { $each: unknown[]; $slice?: number };
type UpdateSpec = {
  $set?: Record<string, unknown>;
  $setOnInsert?: Record<string, unknown>;
  $inc?: Record<string, number>;
  $push?: Record<string, unknown>;
  $unset?: Record<string, unknown>;
};
type UpdateOpts = { upsert?: boolean; returnDocument?: "before" | "after" };

/** Устанавливает значение по dot-notation пути (создаёт вложенные объекты). */
function setPath(doc: Doc, path: string, value: unknown): void {
  const parts = path.split(".");
  let obj = doc as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (obj[key] === null || typeof obj[key] !== "object") obj[key] = {};
    obj = obj[key] as Record<string, unknown>;
  }
  obj[parts[parts.length - 1]!] = value;
}

/** Читает значение по dot-notation пути (undefined, если нет). */
function getPath(doc: Doc, path: string): unknown {
  const parts = path.split(".");
  let obj: unknown = doc;
  for (const key of parts) {
    if (obj === null || typeof obj !== "object") return undefined;
    obj = (obj as Record<string, unknown>)[key];
  }
  return obj;
}

/** Удаляет значение по dot-notation пути (no-op, если пути/родителя нет). */
function unsetPath(doc: Doc, path: string): void {
  const parts = path.split(".");
  let obj = doc as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (obj[key] === null || typeof obj[key] !== "object") return;
    obj = obj[key] as Record<string, unknown>;
  }
  delete obj[parts[parts.length - 1]!];
}

/**
 * Применяет update-операторы к документу (in-place):
 * `$set` (dot-notation), `$inc`, `$push` (со `$each`/`$slice`), `$unset`.
 */
function applyUpdate(doc: Doc, update: UpdateSpec): void {
  for (const [k, v] of Object.entries(update.$set ?? {})) setPath(doc, k, v);
  for (const [k, v] of Object.entries(update.$inc ?? {})) {
    const cur = getPath(doc, k);
    setPath(doc, k, (typeof cur === "number" ? cur : 0) + v);
  }
  for (const k of Object.keys(update.$unset ?? {})) unsetPath(doc, k);
  for (const [k, spec] of Object.entries(update.$push ?? {})) {
    const cur = getPath(doc, k);
    const arr = Array.isArray(cur) ? [...(cur as unknown[])] : [];
    if (spec !== null && typeof spec === "object" && "$each" in spec) {
      const ps = spec as PushSpec;
      arr.push(...ps.$each);
      if (typeof ps.$slice === "number") {
        setPath(
          doc,
          k,
          ps.$slice < 0 ? arr.slice(ps.$slice) : arr.slice(0, ps.$slice),
        );
        continue;
      }
    } else {
      arr.push(spec);
    }
    setPath(doc, k, arr);
  }
}

/** Сравнение значений для сортировки (Date/number/строки). */
function cmp(a: unknown, b: unknown): number {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/** Проверяет, удовлетворяет ли документ фильтру (ключи — dot-notation). */
function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    // $or/$and — массив под-фильтров (нужны для скоупа по активному проекту,
    // см. store/projects.ts projectScopeFilter). Рекурсивно матчим каждый.
    if (key === "$or") {
      const arr = cond as Record<string, unknown>[];
      if (!arr.some((f) => matches(doc, f))) return false;
      continue;
    }
    if (key === "$and") {
      const arr = cond as Record<string, unknown>[];
      if (!arr.every((f) => matches(doc, f))) return false;
      continue;
    }
    const val = getPath(doc, key);
    if (cond instanceof ObjectId) {
      if (!(val instanceof ObjectId) || !val.equals(cond)) return false;
      continue;
    }
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("$lte" in c) {
        if (
          !(val instanceof Date) ||
          !(c.$lte instanceof Date) ||
          val.getTime() > c.$lte.getTime()
        )
          return false;
        continue;
      }
      if ("$lt" in c) {
        if (
          !(val instanceof Date) ||
          !(c.$lt instanceof Date) ||
          val.getTime() >= c.$lt.getTime()
        )
          return false;
        continue;
      }
      if ("$gt" in c) {
        if (val instanceof ObjectId && c.$gt instanceof ObjectId) {
          if (val.toString() <= c.$gt.toString()) return false;
          continue;
        }
        if (val instanceof Date && c.$gt instanceof Date) {
          if (val.getTime() <= c.$gt.getTime()) return false;
          continue;
        }
        // Числовой $gt (напр. монотонный seq событий) — см. ai_agent_events.
        if (typeof val === "number" && typeof c.$gt === "number") {
          if (val <= c.$gt) return false;
          continue;
        }
        return false;
      }
      if ("$ne" in c) {
        if (val === c.$ne) return false;
        continue;
      }
      if ("$in" in c) {
        if (!Array.isArray(c.$in) || !(c.$in as unknown[]).includes(val))
          return false;
        continue;
      }
      if ("$exists" in c) {
        if ((val !== undefined) !== c.$exists) return false;
        continue;
      }
    }
    if (val !== cond) return false;
  }
  return true;
}

function clone(d: Doc): Doc {
  return { ...d };
}

/** Курсор мока: sort / skip / limit / toArray / next. */
class FakeCursor {
  constructor(private arr: Doc[]) {}
  sort(spec: Record<string, 1 | -1>): FakeCursor {
    const entry = Object.entries(spec)[0];
    if (entry) {
      const [key, dir] = entry;
      this.arr = [...this.arr].sort((a, b) => cmp(a[key], b[key]) * dir);
    }
    return this;
  }
  skip(n: number): FakeCursor {
    this.arr = this.arr.slice(n);
    return this;
  }
  limit(n: number): FakeCursor {
    this.arr = this.arr.slice(0, n);
    return this;
  }
  async toArray(): Promise<Doc[]> {
    return this.arr.map(clone);
  }
  async next(): Promise<Doc | null> {
    const first = this.arr[0];
    return first ? clone(first) : null;
  }
}

/** In-memory коллекция. Поле `docs` открыто для инспекции в тестах. */
export class FakeCollection {
  readonly docs: Doc[] = [];

  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    const _id = doc._id ?? new ObjectId();
    this.docs.push({ ...doc, _id });
    return { insertedId: _id };
  }

  async insertMany(
    docs: Doc[],
  ): Promise<{ insertedCount: number; insertedIds: Record<number, ObjectId> }> {
    const insertedIds: Record<number, ObjectId> = {};
    docs.forEach((doc, i) => {
      const _id = doc._id ?? new ObjectId();
      this.docs.push({ ...doc, _id });
      insertedIds[i] = _id;
    });
    return { insertedCount: docs.length, insertedIds };
  }

  async findOne(filter: Record<string, unknown> = {}): Promise<Doc | null> {
    const d = this.docs.find((x) => matches(x, filter));
    return d ? clone(d) : null;
  }

  find(filter: Record<string, unknown> = {}, _opts?: unknown): FakeCursor {
    return new FakeCursor(this.docs.filter((x) => matches(x, filter)));
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: UpdateSpec,
    opts: UpdateOpts = {},
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const d = this.docs.find((x) => matches(x, filter));
    if (d) {
      applyUpdate(d, update);
      return { matchedCount: 1, modifiedCount: 1 };
    }
    if (opts.upsert) {
      this.docs.push(this.buildUpsert(filter, update));
      return { matchedCount: 0, modifiedCount: 0 };
    }
    return { matchedCount: 0, modifiedCount: 0 };
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: UpdateSpec,
  ): Promise<{ modifiedCount: number }> {
    const matched = this.docs.filter((x) => matches(x, filter));
    for (const d of matched) applyUpdate(d, update);
    return { modifiedCount: matched.length };
  }

  async findOneAndUpdate(
    filter: Record<string, unknown>,
    update: UpdateSpec,
    opts: UpdateOpts = {},
  ): Promise<Doc | null> {
    const d = this.docs.find((x) => matches(x, filter));
    if (d) {
      applyUpdate(d, update);
      return clone(d);
    }
    if (opts.upsert) {
      const nd = this.buildUpsert(filter, update);
      this.docs.push(nd);
      return clone(nd);
    }
    return null;
  }

  async deleteOne(
    filter: Record<string, unknown>,
  ): Promise<{ deletedCount: number }> {
    const i = this.docs.findIndex((x) => matches(x, filter));
    if (i >= 0) {
      this.docs.splice(i, 1);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  }

  async deleteMany(
    filter: Record<string, unknown>,
  ): Promise<{ deletedCount: number }> {
    const before = this.docs.length;
    const kept = this.docs.filter((x) => !matches(x, filter));
    const deletedCount = before - kept.length;
    this.docs.length = 0;
    this.docs.push(...kept);
    return { deletedCount };
  }

  private buildUpsert(
    filter: Record<string, unknown>,
    update: UpdateSpec,
  ): Doc {
    const base: Doc = { _id: new ObjectId() };
    for (const [k, v] of Object.entries(filter)) {
      if (
        v === null ||
        typeof v !== "object" ||
        v instanceof ObjectId ||
        v instanceof Date
      ) {
        base[k] = v;
      }
    }
    Object.assign(base, update.$setOnInsert ?? {});
    Object.assign(base, update.$set ?? {});
    return base;
  }
}

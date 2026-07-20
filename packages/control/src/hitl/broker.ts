import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import type { HitlKind, HitlPromptDoc } from "../store/types.js";
import { log } from "../log.js";

/** Вход для создания HITL-промпта. */
export interface CreateHitlInput {
  kind: HitlKind;
  prompt: string;
  /** Номер прогона-инициатора (если запрос пришёл из теста). */
  runSeq?: number;
  /** Таймаут ожидания ответа, мс (иначе дефолт брокера). */
  timeoutMs?: number;
}

/**
 * Брокер human-in-the-loop: тест запрашивает ввод человека (OTP, подтверждение,
 * ручная проверка), оператор отвечает через REST. Хранение — в Mongo
 * (`hitl_prompts`), просрочка pending-промптов чистится периодическим таймером
 * (жизненный цикл `start()` / `shutdown()`, как у Runner).
 */
export class HitlBroker {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    /** Дефолтный таймаут промпта, мс. */
    private readonly defaultTimeoutMs = 5 * 60 * 1000,
  ) {}

  /**
   * Создаёт новый pending-промпт.
   *
   * @param input Вид, текст, опциональные runSeq и таймаут.
   * @returns Созданный документ (с проставленным _id).
   */
  async create(input: CreateHitlInput): Promise<HitlPromptDoc> {
    const now = new Date();
    const timeoutMs =
      input.timeoutMs !== undefined && input.timeoutMs > 0
        ? input.timeoutMs
        : this.defaultTimeoutMs;
    const doc: HitlPromptDoc = {
      kind: input.kind,
      prompt: input.prompt,
      status: "pending",
      createdAt: now,
      expiresAt: new Date(now.getTime() + timeoutMs),
      ...(input.runSeq !== undefined ? { runSeq: input.runSeq } : {}),
    };
    const res = await this.store.hitlPrompts.insertOne(doc);
    doc._id = res.insertedId;
    log.info("hitl prompt created", {
      id: String(doc._id),
      kind: doc.kind,
      runSeq: doc.runSeq,
    });
    return doc;
  }

  /**
   * Отвечает на pending-промпт (идемпотентно по статусу: только pending).
   *
   * @param id         Идентификатор промпта.
   * @param answer     Ответ оператора.
   * @param answeredBy Кто ответил (id/имя оператора).
   * @returns true, если промпт был pending и переведён в answered.
   */
  async answer(
    id: string,
    answer: string,
    answeredBy?: string,
  ): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await this.store.hitlPrompts.findOneAndUpdate(
      { _id: new ObjectId(id), status: "pending" },
      {
        $set: {
          status: "answered",
          answer,
          answeredAt: new Date(),
          ...(answeredBy !== undefined ? { answeredBy } : {}),
        },
      },
      { returnDocument: "after" },
    );
    if (res) log.info("hitl prompt answered", { id, answeredBy });
    return res !== null;
  }

  /**
   * Возвращает промпт по id. Лениво переводит просроченный pending в expired,
   * чтобы лонг-полл клиента получал финальный статус без ожидания таймера.
   *
   * @param id Идентификатор промпта.
   * @returns Документ или null, если не найден / id невалиден.
   */
  async get(id: string): Promise<HitlPromptDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    const doc = await this.store.hitlPrompts.findOne({ _id: new ObjectId(id) });
    if (
      doc &&
      doc.status === "pending" &&
      doc.expiresAt.getTime() <= Date.now()
    ) {
      await this.store.hitlPrompts.updateOne(
        { _id: doc._id, status: "pending" },
        { $set: { status: "expired" } },
      );
      doc.status = "expired";
    }
    return doc;
  }

  /**
   * Список ожидающих ответа промптов (старые сначала).
   *
   * @returns Массив pending-промптов.
   */
  async listPending(): Promise<HitlPromptDoc[]> {
    return this.store.hitlPrompts
      .find({ status: "pending" })
      .sort({ createdAt: 1 })
      .toArray();
  }

  /**
   * Переводит pending-промпты с истёкшим expiresAt в expired.
   *
   * @param now Текущее время (для тестируемости).
   * @returns Количество просроченных промптов.
   */
  async expireStale(now: Date = new Date()): Promise<number> {
    const res = await this.store.hitlPrompts.updateMany(
      { status: "pending", expiresAt: { $lte: now } },
      { $set: { status: "expired" } },
    );
    if (res.modifiedCount > 0)
      log.info("hitl prompts expired", { count: res.modifiedCount });
    return res.modifiedCount;
  }

  /** Запускает фоновую чистку просроченных промптов. */
  start(intervalMs = 30_000): void {
    const tick = async (): Promise<void> => {
      await this.expireStale().catch((err) =>
        log.warn("hitl expire failed", { err: String(err) }),
      );
      this.timer = setTimeout(tick, intervalMs);
    };
    this.timer = setTimeout(tick, intervalMs);
  }

  /** Останавливает фоновую чистку. */
  async shutdown(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

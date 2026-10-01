import cron from "node-cron";
import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import type { Runner } from "../runner/runner.js";
import { assertManagedPlatforms } from "../runner/managedPlatforms.js";
import type { ScheduleDoc } from "../store/types.js";
import { log } from "../log.js";

/**
 * Задача крона (то, что умеет менеджер): один метод остановки/снятия.
 * Абстракция нужна для тестируемости — в тестах подставляем фейковый адаптер
 * без реального node-cron/таймеров.
 */
export interface CronTask {
  /** Останавливает (снимает) задачу. */
  stop(): void | Promise<void>;
}

/** Адаптер планировщика (по умолчанию — node-cron). */
export interface CronAdapter {
  /**
   * Регистрирует cron-задачу и запускает её.
   *
   * @param expression Cron-выражение.
   * @param fn         Колбэк срабатывания.
   * @returns Хендл задачи с методом остановки.
   */
  schedule(expression: string, fn: () => void | Promise<void>): CronTask;
  /** Проверяет валидность cron-выражения. */
  validate(expression: string): boolean;
}

/** Адаптер поверх node-cron: schedule() авто-стартует, destroy() снимает задачу. */
const nodeCronAdapter: CronAdapter = {
  schedule(expression, fn) {
    const task = cron.schedule(expression, () => {
      void fn();
    });
    // destroy(), а не stop(): при перерегистрации/удалении убираем задачу из
    // реестра node-cron целиком, чтобы остановленные задачи не накапливались.
    return { stop: () => task.destroy() };
  },
  validate: (expression) => cron.validate(expression),
};

/**
 * Менеджер расписаний автозапуска прогонов.
 *
 * При старте (`loadAll`) поднимает все включённые расписания из БД и регистрирует
 * их в кроне. При CRUD-операциях (`register`/`unregister`) перерегистрирует
 * конкретное расписание: сначала снимает старую задачу (`task.stop()`), затем,
 * если расписание включено, ставит новую. Каждое срабатывание ставит прогон в
 * очередь раннера (`enqueue`, `trigger.type = "schedule"`) и обновляет
 * `lastRunAt`/`lastRunSeq` расписания.
 */
export class ScheduleManager {
  private readonly store: Store;
  private readonly runner: Pick<Runner, "enqueue">;
  private readonly cron: CronAdapter;
  /** Активные задачи крона по строковому id расписания. */
  private readonly tasks = new Map<string, CronTask>();

  constructor(deps: {
    store: Store;
    runner: Pick<Runner, "enqueue">;
    /** Адаптер планировщика (для тестов); по умолчанию — node-cron. */
    cron?: CronAdapter;
  }) {
    this.store = deps.store;
    this.runner = deps.runner;
    this.cron = deps.cron ?? nodeCronAdapter;
  }

  /**
   * Поднимает все включённые расписания из БД и регистрирует их.
   *
   * @returns Число фактически зарегистрированных (валидных) расписаний.
   */
  async loadAll(): Promise<number> {
    const docs = await this.store.schedules.find({ enabled: true }).toArray();
    let registered = 0;
    for (const doc of docs) {
      if (this.register(doc)) registered++;
    }
    log.info("schedules loaded", { total: docs.length, registered });
    return registered;
  }

  /**
   * (Пере)регистрирует расписание: снимает прежнюю задачу того же id и, если
   * расписание включено и cron валиден, ставит новую.
   *
   * @param doc Документ расписания (обязателен `_id`).
   * @returns true, если задача была зарегистрирована (расписание активно и валидно).
   */
  register(doc: ScheduleDoc): boolean {
    const id = String(doc._id);
    this.unregister(id);
    if (!doc.enabled) return false;
    if (!this.cron.validate(doc.cron)) {
      log.warn("schedule has invalid cron — пропущено", {
        id,
        name: doc.name,
        cron: doc.cron,
      });
      return false;
    }
    const task = this.cron.schedule(doc.cron, () =>
      this.tasks.get(id) === task ? this.fire(doc) : undefined,
    );
    this.tasks.set(id, task);
    log.info("schedule registered", { id, name: doc.name, cron: doc.cron });
    return true;
  }

  /**
   * Снимает задачу расписания (если была).
   *
   * @param id Строковый id расписания.
   */
  unregister(id: string): void {
    const task = this.tasks.get(id);
    if (!task) return;
    try {
      void Promise.resolve(task.stop()).catch((err) =>
        log.warn("schedule task stop failed", { id, err: String(err) }),
      );
    } catch (err) {
      log.warn("schedule task stop failed", { id, err: String(err) });
    }
    this.tasks.delete(id);
  }

  /** Снимает все задачи (graceful shutdown). */
  stopAll(): void {
    for (const id of [...this.tasks.keys()]) this.unregister(id);
  }

  /** Число активных зарегистрированных задач (для диагностики/тестов). */
  size(): number {
    return this.tasks.size;
  }

  /**
   * Обработчик срабатывания расписания: ставит прогон в очередь и обновляет
   * `lastRunAt`/`lastRunSeq`. Ошибки логируются, не пробрасываются (крон не
   * должен падать).
   *
   * @param doc Документ расписания (снимок на момент регистрации).
   */
  private async fire(doc: ScheduleDoc): Promise<void> {
    try {
      assertManagedPlatforms(doc.platforms);
      if (this.store.projects && this.store.settings) {
        // Old schedules have no immutable identity. Never run them against
        // whichever project happens to be selected when the timer fires.
        const projectId = doc.executionContext?.projectId;
        if (!projectId || !ObjectId.isValid(projectId)) {
          throw new Error(
            "Сохраните расписание заново: отсутствует точный project/target snapshot",
          );
        }
        if (
          !(await this.store.projects.findOne({ _id: new ObjectId(projectId) }))
        ) {
          throw new Error("Проект расписания удалён");
        }
      }
      const run = await this.runner.enqueue({
        ...(doc.suite ? { suite: doc.suite } : {}),
        env: doc.env,
        ...(doc.scenarios && doc.scenarios.length > 0
          ? { scenarios: doc.scenarios }
          : {}),
        ...(doc.accountId ? { accountId: doc.accountId } : {}),
        ...(doc.accountRole ? { accountRole: doc.accountRole } : {}),
        ...(doc.sessionName !== undefined
          ? { sessionName: doc.sessionName }
          : {}),
        ...(doc.browserProfile ? { browserProfile: doc.browserProfile } : {}),
        ...(doc.browserState ? { browserState: doc.browserState } : {}),
        ...(doc.executionContext
          ? { executionContext: doc.executionContext }
          : {}),
        trigger: { type: "schedule", actor: doc.name },
      });
      await this.store.schedules.updateOne(
        { _id: doc._id },
        { $set: { lastRunAt: new Date(), lastRunSeq: run.seq } },
      );
      log.info("schedule fired", { name: doc.name, seq: run.seq });
    } catch (err) {
      log.error("schedule fire failed", {
        name: doc.name,
        err: String(err),
      });
    }
  }
}

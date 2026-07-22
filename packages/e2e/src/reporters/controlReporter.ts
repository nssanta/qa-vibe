import type {
  FullConfig,
  Reporter,
  Suite,
  TestCase,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";

/**
 * Playwright-репортер live-прогресса для QA control-plane.
 *
 * Шлёт события (`run-begin` / `test-begin` / `test-end` / `step` / `step-end`)
 * в control-plane, чтобы панель показывала живой ход прогона и полный журнал
 * шагов. Активен только если задан `QA_CONTROL_URL` и `QA_RUN_SEQ` (то есть
 * прогон запущен раннером control-plane) — при локальном запуске
 * `playwright test` репортер молчит.
 *
 * Гарантии: отправка fire-and-forget (никогда не роняет тесты), последовательная
 * очередь промисов (не спамим параллельно), сетевые ошибки глотаются молча.
 * `step-end` дополнительно батчится (см. {@link ControlReporter.queueStepEnd}),
 * остальные события шлются по одному сразу же — как и раньше.
 */

const CONTROL_URL = (process.env.QA_CONTROL_URL ?? "").trim();
const INTERNAL_SECRET = (process.env.QA_INTERNAL_SECRET ?? "").trim();
const RUN_SEQ = (process.env.QA_RUN_SEQ ?? "").trim();

/** Не чаще какого интервала (мс) отправляем накопленную пачку `step-end`. */
const STEP_END_FLUSH_MS = 700;

/**
 * Префиксы человекочитаемых заголовков шагов `pw:api`, которые считаем
 * навигацией/действием пользователя (см. `renderTitleForCall` в
 * playwright-core: "Navigate to …", "Click", "Fill …", "Press …" и т.п.).
 * Геттеры (`Get content`, `Is visible`…) и служебные шаги сюда не попадают.
 */
const PW_API_ACTION_TITLE_PREFIXES = [
  "navigate to",
  "click",
  "double click",
  "fill",
  "press",
  "check",
  "uncheck",
  "select option",
  "set input files",
  "type",
  "tap",
  "hover",
  "drag and drop",
];

/** Тело события `test-end` / `step-end` (общая часть). */
type ControlEvent =
  | { type: "run-begin"; total: number }
  | { type: "test-begin"; title: string; project: string; scenarioId?: string }
  | {
      type: "test-end";
      title: string;
      project: string;
      scenarioId?: string;
      status: TestResult["status"];
      durationMs: number;
      /** Индекс попытки (0 — первая, >0 — ретрай). Нужен control для счётчика done. */
      retry: number;
      error?: string;
    }
  | { type: "step"; title: string; testTitle: string }
  | {
      /** Полная запись журнала шагов (для `GET /runs/:seq/log`). */
      type: "step-end";
      testTitle: string;
      project: string;
      title: string;
      category: string;
      durationMs: number;
      /** Вложенность (0 — шаг верхнего уровня). Шлём только depth ≤ 2. */
      depth: number;
      error?: string;
    };

export default class ControlReporter implements Reporter {
  /** Последовательная очередь отправок (чтобы не спамить параллельно). */
  private queue: Promise<void> = Promise.resolve();
  /** Репортер активен только при заданных URL и seq прогона. */
  private readonly active = CONTROL_URL !== "" && RUN_SEQ !== "";
  /** Накопленные, но ещё не отправленные события `step-end`. */
  private stepEndBuffer: Extract<ControlEvent, { type: "step-end" }>[] = [];
  /** Таймер отложенной отправки пачки `step-end` (null — не запланирован). */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  onBegin(_config: FullConfig, suite: Suite): void {
    if (!this.active) return;
    this.enqueue({ type: "run-begin", total: suite.allTests().length });
  }

  onTestBegin(test: TestCase): void {
    if (!this.active) return;
    this.enqueue({
      type: "test-begin",
      title: test.title,
      project: projectName(test),
      ...(scenarioId(test) ? { scenarioId: scenarioId(test) } : {}),
    });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (!this.active) return;
    this.enqueue({
      type: "test-end",
      title: test.title,
      project: projectName(test),
      ...(scenarioId(test) ? { scenarioId: scenarioId(test) } : {}),
      status: result.status,
      durationMs: result.duration,
      retry: result.retry,
      ...(result.error?.message
        ? { error: result.error.message.slice(0, 500) }
        : {}),
    });
  }

  onStepBegin(test: TestCase, _result: TestResult, step: TestStep): void {
    if (!this.active) return;
    // Живой лог «куда кликает»: шлём именованные test.step и вызовы playwright
    // API (pw:api — click/fill/goto/press/waitFor…; их title содержит действие и
    // часто селектор). Категории expect/hook/fixture пропускаем, чтобы не спамить.
    if (step.category !== "test.step" && step.category !== "pw:api") return;
    this.enqueue({ type: "step", title: step.title, testTitle: test.title });
  }

  onStepEnd(test: TestCase, _result: TestResult, step: TestStep): void {
    if (!this.active) return;
    // Полный журнал шагов (для GET /runs/:seq/log): именованные test.step —
    // всегда; из pw:api — только навигация/действия (см.
    // PW_API_ACTION_TITLE_PREFIXES), геттеры/служебные шаги пропускаем.
    if (step.category !== "test.step" && step.category !== "pw:api") return;
    if (step.category === "pw:api" && !isTrackedPwApiTitle(step.title)) return;
    const depth = stepDepth(step);
    if (depth > 2) return;
    this.queueStepEnd({
      type: "step-end",
      testTitle: test.title,
      project: projectName(test),
      title: step.title,
      category: step.category,
      durationMs: step.duration,
      depth,
      ...(step.error?.message
        ? { error: step.error.message.slice(0, 500) }
        : {}),
    });
  }

  async onEnd(): Promise<void> {
    if (!this.active) return;
    // Финальный flush накопленной пачки step-end перед ожиданием хвоста очереди.
    this.flushStepEnds();
    // Дожидаемся хвоста очереди, но не дольше 3с — репортер не должен
    // затягивать завершение прогона из-за медленного/недоступного control-plane.
    await Promise.race([
      this.queue,
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
  }

  /** Ставит событие в последовательную очередь отправок. */
  private enqueue(event: ControlEvent): void {
    this.queue = this.queue.then(() => this.send(event)).catch(() => {});
  }

  /**
   * Копит `step-end` в буфер и планирует отправку пачкой не чаще раза в
   * {@link STEP_END_FLUSH_MS} — иначе живой лог шагов заспамил бы
   * control-plane отдельным HTTP-запросом на каждый клик/ввод.
   */
  private queueStepEnd(
    event: Extract<ControlEvent, { type: "step-end" }>,
  ): void {
    this.stepEndBuffer.push(event);
    if (this.flushTimer === null) {
      this.flushTimer = setTimeout(
        () => this.flushStepEnds(),
        STEP_END_FLUSH_MS,
      );
    }
  }

  /** Отправляет накопленную пачку `step-end` (если она непуста) одним массивом. */
  private flushStepEnds(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.stepEndBuffer.length === 0) return;
    const batch = this.stepEndBuffer;
    this.stepEndBuffer = [];
    this.queue = this.queue.then(() => this.send(batch)).catch(() => {});
  }

  /** Отправляет одно событие или пачку (ошибки сети глотаются молча). */
  private async send(event: ControlEvent | ControlEvent[]): Promise<void> {
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (INTERNAL_SECRET !== "")
        headers["x-internal-secret"] = INTERNAL_SECRET;
      await fetch(`${CONTROL_URL}/api/v1/qa/internal/runs/${RUN_SEQ}/events`, {
        method: "POST",
        headers,
        body: JSON.stringify(event),
      });
    } catch {
      // Репортер НИКОГДА не роняет тесты: любые ошибки сети игнорируем.
    }
  }
}

/** Вложенность шага: число предков по цепочке `parent` (0 — верхний уровень). */
function stepDepth(step: TestStep): number {
  let depth = 0;
  let cur = step.parent;
  while (cur) {
    depth++;
    cur = cur.parent;
  }
  return depth;
}

/**
 * true, если заголовок шага `pw:api` — навигация/действие пользователя
 * (goto/click/fill/press/check/selectOption/upload и т.п.), а не геттер
 * (`Get content`, `Is visible`…) или иная служебная операция.
 */
function isTrackedPwApiTitle(title: string): boolean {
  const t = title.toLowerCase();
  return PW_API_ACTION_TITLE_PREFIXES.some((p) => t.startsWith(p));
}

/** Имя проекта Playwright для теста (пусто, если недоступно). */
function projectName(test: TestCase): string {
  return test.parent.project()?.name ?? "";
}

/** id сценария каталога из аннотации `scenario-id` (или undefined). */
function scenarioId(test: TestCase): string | undefined {
  return test.annotations.find((a) => a.type === "scenario-id")?.description;
}

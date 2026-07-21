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
 * Шлёт события (`run-begin` / `test-begin` / `test-end`) в control-plane, чтобы
 * панель показывала живой ход прогона. Активен только если задан `QA_CONTROL_URL`
 * и `QA_RUN_SEQ` (то есть прогон запущен раннером control-plane) — при локальном
 * запуске `playwright test` репортер молчит.
 *
 * Гарантии: отправка fire-and-forget (никогда не роняет тесты), последовательная
 * очередь промисов (не спамим параллельно), сетевые ошибки глотаются молча.
 */

const CONTROL_URL = (process.env.QA_CONTROL_URL ?? "").trim();
const INTERNAL_SECRET = (process.env.QA_INTERNAL_SECRET ?? "").trim();
const RUN_SEQ = (process.env.QA_RUN_SEQ ?? "").trim();

/** Тело события, отправляемого в control-plane. */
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
  | { type: "step"; title: string; testTitle: string };

export default class ControlReporter implements Reporter {
  /** Последовательная очередь отправок (чтобы не спамить параллельно). */
  private queue: Promise<void> = Promise.resolve();
  /** Репортер активен только при заданных URL и seq прогона. */
  private readonly active = CONTROL_URL !== "" && RUN_SEQ !== "";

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

  async onEnd(): Promise<void> {
    if (!this.active) return;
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

  /** Отправляет одно событие (ошибки сети глотаются молча). */
  private async send(event: ControlEvent): Promise<void> {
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

/** Имя проекта Playwright для теста (пусто, если недоступно). */
function projectName(test: TestCase): string {
  return test.parent.project()?.name ?? "";
}

/** id сценария каталога из аннотации `scenario-id` (или undefined). */
function scenarioId(test: TestCase): string | undefined {
  return test.annotations.find((a) => a.type === "scenario-id")?.description;
}

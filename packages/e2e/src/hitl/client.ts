/**
 * HTTP-клиент HITL-брокера control-plane для использования из тестов Playwright.
 *
 * Назначение: тест, наткнувшийся на шаг, требующий человека (ввод OTP-кода,
 * подтверждение, ручная проверка), создаёт промпт в control-plane и ждёт, пока
 * оператор ответит через REST/панель/бота. Клиент использует лонг-полл: сервер
 * держит GET-запрос до появления финального статуса или до истечения `waitMs`.
 *
 * Как это подключается фикстурой: в фикстуре (напр. `fixtures/hitl.ts`) создаётся
 * один `HitlClient(baseUrl, secret)` из env (`QA_CONTROL_URL` + `INTERNAL_SECRET`)
 * и прокидывается в тест. Тест вызывает `await hitl.request("otp-email", "Введите
 * код из письма для user@...", { runSeq })` и получает строку-ответ; по истечении
 * таймаута бросается `HitlTimeoutError`, что фейлит шаг с понятным сообщением.
 *
 * Зависимостей от остального @qa/e2e нет — только глобальный `fetch` (Node 24).
 */

/** Виды HITL-запросов (зеркало контракта control-plane). */
export type HitlKind =
  "otp-email" | "otp-sms" | "confirm" | "credential" | "manual-check";

/** Опции запроса. */
export interface HitlRequestOptions {
  /** Таймаут ожидания ответа, мс (по умолчанию 5 минут). */
  timeoutMs?: number;
  /** Номер прогона-инициатора (для связи промпта с прогоном). */
  runSeq?: number;
}

/** Бросается, когда промпт истёк/отменён, либо вышел общий таймаут ожидания. */
export class HitlTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HitlTimeoutError";
  }
}

/** Форма промпта, возвращаемая control-plane. */
interface HitlPrompt {
  status: "pending" | "answered" | "expired" | "cancelled";
  answer?: string;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
/** Длительность одного лонг-полла на стороне сервера, мс. */
const POLL_WINDOW_MS = 25_000;

/**
 * Клиент HITL-брокера. `baseUrl` должен указывать на базу QA-API
 * (например, `http://qa-control:8080/api/v1/qa`).
 */
export class HitlClient {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
  ) {}

  /**
   * Создаёт промпт и ждёт ответа оператора (лонг-полл).
   *
   * @param kind   Вид запроса.
   * @param prompt Текст оператору (что ввести/подтвердить).
   * @param opts   Таймаут и runSeq.
   * @returns Ответ оператора.
   * @throws HitlTimeoutError при истечении/отмене промпта или общего таймаута.
   * @throws Error при ошибке HTTP-запроса.
   */
  async request(
    kind: HitlKind,
    prompt: string,
    opts: HitlRequestOptions = {},
  ): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const created = await this.post<{ id: string }>("/hitl", {
      kind,
      prompt,
      ...(opts.runSeq !== undefined ? { runSeq: opts.runSeq } : {}),
      timeoutMs,
    });
    const id = created.id;
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const waitMs = Math.min(
        POLL_WINDOW_MS,
        Math.max(0, deadline - Date.now()),
      );
      const { prompt: doc } = await this.get<{ prompt: HitlPrompt }>(
        `/hitl/${id}?waitMs=${waitMs}`,
      );
      if (doc.status === "answered") return doc.answer ?? "";
      if (doc.status === "expired" || doc.status === "cancelled") {
        throw new HitlTimeoutError(
          `HITL-промпт ${id} завершился со статусом ${doc.status}`,
        );
      }
      if (Date.now() >= deadline) {
        throw new HitlTimeoutError(
          `HITL-промпт ${id} не получил ответ за ${timeoutMs}мс`,
        );
      }
    }
  }

  /** POST с внутренним секретом и разбором JSON. */
  private async post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": this.secret,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HITL POST ${path} → ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  /** GET с внутренним секретом и разбором JSON. */
  private async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: { "x-internal-secret": this.secret },
    });
    if (!res.ok) {
      throw new Error(`HITL GET ${path} → ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  }
}

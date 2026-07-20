import type { Response } from "express";
import { log } from "../log.js";

/**
 * Кадр живого предпросмотра (CDP screencast, вариант A: прогон в режиме
 * наблюдения). JPEG в base64, шлёт раннер (child-процесс `npx playwright
 * test`) через POST .../internal/runs/:seq/frame.
 */
export interface LiveFrame {
  frameNo: number;
  ts: number;
  dataBase64: string;
}

/**
 * Валидирует «сырое» тело POST .../internal/runs/:seq/frame.
 *
 * @param body Произвольный JSON из тела запроса.
 * @returns Разобранный кадр или null, если структура невалидна.
 */
export function parseLiveFrame(body: unknown): LiveFrame | null {
  if (body === null || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (
    typeof b.frameNo !== "number" ||
    !Number.isFinite(b.frameNo) ||
    typeof b.ts !== "number" ||
    !Number.isFinite(b.ts) ||
    typeof b.dataBase64 !== "string" ||
    b.dataBase64 === ""
  ) {
    return null;
  }
  return { frameNo: b.frameNo, ts: b.ts, dataBase64: b.dataBase64 };
}

/** Состояние одного прогона в реестре: последний кадр + активные SSE-подписчики. */
interface SeqState {
  lastFrame: LiveFrame | null;
  subscribers: Set<Response>;
}

/**
 * Результат {@link LiveHub.subscribe}:
 * - `"ok"` — подписка зарегистрирована;
 * - `"inactive"` — для seq нет активной live-сессии (не начата через
 *   {@link LiveHub.begin} или уже завершена через {@link LiveHub.end|end});
 *   хаб сам отправил `event: end` и закрыл соединение — вызывающему делать
 *   ничего больше не нужно;
 * - `"limit"` — достигнут лимит подписчиков на seq; вызывающий сам решает,
 *   что ответить клиенту (сессия активна, состояние НЕ создавалось заново).
 */
export type LiveSubscribeResult = "ok" | "inactive" | "limit";

/**
 * In-memory реестр живых кадров прогонов (CDP screencast, вариант A).
 *
 * Кадры эфемерны — НЕ пишутся в Mongo: на каждый seq хранится только
 * последний присланный кадр плюс множество открытых SSE-подключений панели.
 *
 * Жизненный цикл записи seq — явный (важно для памяти: seq монотонно растёт):
 * - {@link begin} — раннер вызывает СТРОГО при старте live-прогона (см.
 *   runner.ts, там же, где включается live/QA_LIVE). Создаёт пустую запись.
 * - {@link publishFrame} и {@link subscribe} НИЧЕГО не создают: если для seq
 *   нет активной записи (прогон не live, ещё не начался или уже завершён) —
 *   publishFrame молча игнорирует «зомби»-кадр, а subscribe сразу отдаёт
 *   `event: end` и закрывает соединение.
 * - {@link end} — раннер вызывает на любом пути завершения прогона:
 *   рассылает `event: end`, закрывает все открытые соединения и полностью
 *   удаляет запись seq из Map.
 *
 * При разрыве подключения (req 'close') вызывающий должен вызвать
 * {@link unsubscribe}, иначе подписчик утечёт (эта часть жизненного цикла не
 * связана с seq — только со списком подписчиков внутри записи).
 */
export class LiveHub {
  private readonly seqs = new Map<number, SeqState>();

  /**
   * @param maxSubscribersPerSeq Лимит одновременных SSE-подписчиков на один
   *   прогон (защита от неограниченного роста памяти/файловых дескрипторов).
   */
  constructor(private readonly maxSubscribersPerSeq = 10) {}

  /**
   * Безопасная запись в SSE-поток: перехватывает исключение, если соединение
   * уже оборвано (иначе необработанное 'error' на res валит весь процесс —
   * см. код-ревью MAJOR 3).
   *
   * @param res   Express-response, в который пишем.
   * @param chunk Готовый SSE-чанк (event/data).
   * @returns true, если запись прошла успешно.
   */
  private safeWrite(res: Response, chunk: string): boolean {
    try {
      res.write(chunk);
      return true;
    } catch (err) {
      log.warn("live: res.write упал — подписчик уже отвалился", {
        err: String(err),
      });
      return false;
    }
  }

  /**
   * Безопасное завершение SSE-потока: перехватывает исключение повторного
   * end() на уже закрытом соединении.
   *
   * @param res Express-response, который закрываем.
   */
  private safeEnd(res: Response): void {
    try {
      res.end();
    } catch (err) {
      log.warn("live: res.end упал — подписчик уже отвалился", {
        err: String(err),
      });
    }
  }

  /**
   * Начинает live-сессию прогона: создаёт пустую запись seq (без кадра и
   * подписчиков), если её ещё нет. Вызывать СТРОГО при старте live-прогона
   * (RunDoc.live === true) — до этого publishFrame/subscribe для seq не
   * создают запись (см. класс {@link LiveHub}).
   *
   * Идемпотентно: повторный begin(seq) для уже начатой сессии не затирает
   * текущее состояние (lastFrame/подписчиков).
   *
   * @param seq Номер прогона.
   */
  begin(seq: number): void {
    if (!this.seqs.has(seq)) {
      this.seqs.set(seq, { lastFrame: null, subscribers: new Set() });
    }
  }

  /**
   * Публикует кадр: запоминает его как последний и рассылает всем текущим
   * подписчикам прогона событием `frame`. Если для seq нет активной сессии
   * (не начата через {@link begin} или уже завершена через {@link end}) —
   * кадр молча игнорируется (опоздавший fire-and-forget кадр от раннера).
   *
   * @param seq   Номер прогона.
   * @param frame Кадр (см. {@link parseLiveFrame}).
   */
  publishFrame(seq: number, frame: LiveFrame): void {
    const s = this.seqs.get(seq);
    if (!s) return;
    s.lastFrame = frame;
    const payload = `event: frame\ndata: ${JSON.stringify(frame)}\n\n`;
    for (const res of [...s.subscribers]) {
      if (!this.safeWrite(res, payload)) {
        // Соединение оборвано — снимаем битого подписчика, чтобы не писать в
        // него на каждом следующем кадре.
        s.subscribers.delete(res);
      }
    }
  }

  /**
   * Подписывает SSE-соединение на кадры прогона. Если уже есть последний
   * кадр — отдаёт его сразу же (панель не ждёт следующего тика).
   *
   * @param seq Номер прогона.
   * @param res Express-response открытого SSE-соединения.
   * @returns см. {@link LiveSubscribeResult}.
   */
  subscribe(seq: number, res: Response): LiveSubscribeResult {
    const s = this.seqs.get(seq);
    if (!s) {
      // Сессии нет (не начата или уже завершена) — состояние НЕ создаём,
      // сразу закрываем поток с event:end (см. класс {@link LiveHub}).
      this.safeWrite(res, "event: end\ndata: {}\n\n");
      this.safeEnd(res);
      return "inactive";
    }
    if (s.subscribers.size >= this.maxSubscribersPerSeq) return "limit";
    s.subscribers.add(res);
    // На случай, если сокет оборвётся между кадрами: без слушателя 'error'
    // Node по умолчанию бросает необработанное исключение и валит процесс.
    res.on("error", (err) => {
      log.warn("live: 'error' на подписке — снимаем подписчика", {
        seq,
        err: String(err),
      });
      this.unsubscribe(seq, res);
    });
    if (s.lastFrame) {
      const ok = this.safeWrite(
        res,
        `event: frame\ndata: ${JSON.stringify(s.lastFrame)}\n\n`,
      );
      if (!ok) s.subscribers.delete(res);
    }
    return "ok";
  }

  /**
   * Отписывает соединение (вызывать на req 'close', иначе подписчик утечёт).
   *
   * @param seq Номер прогона.
   * @param res Тот же res, что передавался в {@link subscribe}.
   */
  unsubscribe(seq: number, res: Response): void {
    this.seqs.get(seq)?.subscribers.delete(res);
  }

  /** Текущее число подписчиков на seq (для тестов/диагностики). */
  subscriberCount(seq: number): number {
    return this.seqs.get(seq)?.subscribers.size ?? 0;
  }

  /**
   * Завершает live-сессию прогона: рассылает `event: end`, закрывает все
   * открытые соединения и полностью очищает запись seq. No-op, если сессии
   * нет (не начата или уже завершена ранее).
   *
   * @param seq Номер прогона.
   */
  end(seq: number): void {
    const s = this.seqs.get(seq);
    if (!s) return;
    for (const res of [...s.subscribers]) {
      this.safeWrite(res, "event: end\ndata: {}\n\n");
      this.safeEnd(res);
    }
    this.seqs.delete(seq);
  }
}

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

/** Кнопка мыши для команды ввода take-control (по умолчанию левая). */
export type LiveMouseButton = "left" | "right" | "middle";

/**
 * Команда мыши обратного канала ввода (take-control). Координаты `x`/`y`
 * НОРМАЛИЗОВАНЫ в диапазоне 0..1 относительно кадра (панель считает их от
 * реального размера `<img>`, раннер умножает на размеры вьюпорта из metadata
 * кадра). `action`:
 *  - `move` — навести курсор (mouseMoved);
 *  - `down`/`up` — нажать/отпустить кнопку (для перетаскиваний);
 *  - `click` — press+release в одной точке (обычный клик).
 */
export interface LiveMouseCmd {
  type: "mouse";
  action: "click" | "move" | "down" | "up";
  x: number;
  y: number;
  button?: LiveMouseButton;
}

/**
 * Команда клавиатуры. Либо печатаемый `text` (вставляется как есть через
 * `Input.insertText`), либо именованная `key` (Enter/Backspace/ArrowDown/…,
 * применяется через `Input.dispatchKeyEvent`). Хотя бы одно поле непустое.
 */
export interface LiveKeyCmd {
  type: "key";
  key?: string;
  text?: string;
}

/**
 * Команда прокрутки колесом. `x`/`y` НОРМАЛИЗОВАНЫ 0..1 (точка курсора над
 * которой крутим), дельты — в CSS-пикселях (как `WheelEvent.deltaX/deltaY`).
 */
export interface LiveScrollCmd {
  type: "scroll";
  x: number;
  y: number;
  deltaY: number;
  deltaX?: number;
}

/** Любая команда обратного канала ввода (take-control). */
export type LiveInputCmd = LiveMouseCmd | LiveKeyCmd | LiveScrollCmd;

/** Допустимые действия мыши (валидация тела POST .../input). */
const MOUSE_ACTIONS: readonly LiveMouseCmd["action"][] = [
  "click",
  "move",
  "down",
  "up",
];

/** Допустимые кнопки мыши (валидация тела POST .../input). */
const MOUSE_BUTTONS: readonly LiveMouseButton[] = ["left", "right", "middle"];

/** Ограничивает число в [0, 1] (нормализованная координата кадра). */
function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Валидирует «сырое» тело POST .../runs/:seq/input — одну команду ввода.
 *
 * Нормализованные координаты приводятся к [0, 1] (защита от кривых значений
 * панели/старого клиента). Возвращает null, если структура невалидна.
 *
 * @param body Произвольный JSON из тела запроса.
 * @returns Разобранная команда ввода или null.
 */
export function parseLiveInput(body: unknown): LiveInputCmd | null {
  if (body === null || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.type === "mouse") {
    if (
      typeof b.action !== "string" ||
      !MOUSE_ACTIONS.includes(b.action as LiveMouseCmd["action"]) ||
      typeof b.x !== "number" ||
      !Number.isFinite(b.x) ||
      typeof b.y !== "number" ||
      !Number.isFinite(b.y)
    ) {
      return null;
    }
    const cmd: LiveMouseCmd = {
      type: "mouse",
      action: b.action as LiveMouseCmd["action"],
      x: clamp01(b.x),
      y: clamp01(b.y),
    };
    if (
      typeof b.button === "string" &&
      MOUSE_BUTTONS.includes(b.button as LiveMouseButton)
    ) {
      cmd.button = b.button as LiveMouseButton;
    }
    return cmd;
  }
  if (b.type === "key") {
    const hasText = typeof b.text === "string" && b.text !== "";
    const hasKey = typeof b.key === "string" && b.key !== "";
    if (!hasText && !hasKey) return null;
    const cmd: LiveKeyCmd = { type: "key" };
    if (hasText) cmd.text = b.text as string;
    if (hasKey) cmd.key = b.key as string;
    return cmd;
  }
  if (b.type === "scroll") {
    if (
      typeof b.x !== "number" ||
      !Number.isFinite(b.x) ||
      typeof b.y !== "number" ||
      !Number.isFinite(b.y) ||
      typeof b.deltaY !== "number" ||
      !Number.isFinite(b.deltaY)
    ) {
      return null;
    }
    const cmd: LiveScrollCmd = {
      type: "scroll",
      x: clamp01(b.x),
      y: clamp01(b.y),
      deltaY: b.deltaY,
    };
    if (typeof b.deltaX === "number" && Number.isFinite(b.deltaX)) {
      cmd.deltaX = b.deltaX;
    }
    return cmd;
  }
  return null;
}

/**
 * Состояние одного прогона в реестре: последний кадр, активные SSE-подписчики
 * и буфер команд обратного канала ввода (take-control) — раннер забирает их
 * поллингом через {@link LiveHub.drainInput}.
 */
interface SeqState {
  lastFrame: LiveFrame | null;
  subscribers: Set<Response>;
  inputQueue: LiveInputCmd[];
}

/**
 * Верхняя граница буфера команд ввода на seq. Раннер дренит буфер часто
 * (~каждые 300мс), так что переполнение возможно лишь при аномалии — тогда
 * дропаем самые старые команды (сохраняя порядок свежих). Защита памяти.
 */
const MAX_INPUT_QUEUE = 500;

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
      this.seqs.set(seq, {
        lastFrame: null,
        subscribers: new Set(),
        inputQueue: [],
      });
    }
  }

  /**
   * Складывает команду обратного канала ввода (take-control) в буфер seq.
   * Работает ТОЛЬКО при активной live-сессии (создана через {@link begin} и
   * ещё не завершена через {@link end}) — иначе команда молча дропается (как и
   * publishFrame для неактивного seq). Буфер ограничен {@link MAX_INPUT_QUEUE}:
   * при переполнении дропаются самые старые команды.
   *
   * @param seq Номер прогона.
   * @param cmd Команда ввода (см. {@link parseLiveInput}).
   * @returns true, если команда принята в буфер активной сессии.
   */
  pushInput(seq: number, cmd: LiveInputCmd): boolean {
    const s = this.seqs.get(seq);
    if (!s) return false;
    s.inputQueue.push(cmd);
    if (s.inputQueue.length > MAX_INPUT_QUEUE) {
      s.inputQueue.splice(0, s.inputQueue.length - MAX_INPUT_QUEUE);
    }
    return true;
  }

  /**
   * Забирает и очищает накопленный буфер команд ввода seq (раннер поллит эту
   * ручку и применяет команды к CDP-сессии). Пустой массив, если сессии нет
   * или команд не накоплено.
   *
   * @param seq Номер прогона.
   * @returns Команды в порядке поступления (буфер после вызова пуст).
   */
  drainInput(seq: number): LiveInputCmd[] {
    const s = this.seqs.get(seq);
    if (!s || s.inputQueue.length === 0) return [];
    const out = s.inputQueue;
    s.inputQueue = [];
    return out;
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
      // reason:"inactive" — маркер для панели: этот отказ приходит ТОЛЬКО когда
      // прогон уже running (HTTP-слой сверяет статус ДО вызова subscribe), то
      // есть это гонка cold-start (кадровая сессия ещё не начата), а НЕ конец
      // прогона. Панель по этому reason мягко переподключается, а не гасит экран
      // (штатный конец из end() шлёт пустой data:{} — см. ниже).
      this.safeWrite(
        res,
        `event: end\ndata: ${JSON.stringify({ reason: "inactive" })}\n\n`,
      );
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

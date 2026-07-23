import type {
  ConsoleMessage,
  Page,
  Request,
  Response,
  TestInfo,
} from "@playwright/test";

/**
 * Захват консоли/сети/SSE браузера в наблюдаемых прогонах control-plane —
 * доп. «каналы наблюдаемости» для панели (вкладки лога) и ИИ-диагностики.
 * Задача #19 (e2e-половина; control-plane половина — принять эти же события
 * на `POST .../runs/:seq/events` — вне зоны этого пакета).
 *
 * КОНТРАКТ СОБЫТИЙ (зафиксирован координатором, форму не менять):
 *  - `{ type:"console", ts, payload:{ level, text, location?, scenarioId? } }`
 *  - `{ type:"network", ts, payload:{ method, url, status?, resourceType?,
 *       durationMs?, failed?, errorText?, scenarioId? } }`
 *  - `{ type:"sse", ts, payload:{ url, phase, eventName?, dataPreview?,
 *       bytes?, scenarioId? } }`
 *
 * ДОСТАВКА: тот же URL и та же батч-форма (JSON-массив событий), что шлёт
 * `../reporters/controlReporter` в `send()` — `POST
 * ${QA_CONTROL_URL}/api/v1/qa/internal/runs/${QA_RUN_SEQ}/events` с заголовком
 * `x-internal-secret`. Сам класс `ControlReporter` живёт в процессе
 * Playwright-раннера (реализует интерфейс `Reporter`) и не виден воркеру
 * теста — литерально переиспользовать его экземпляр нельзя, поэтому здесь
 * воспроизводится тот же wire-контракт заново, как это уже делают `./screencast`
 * (`postFrame`) и `../templates/visualCheck` (`postVisualCheck`) для своих
 * подэндпоинтов того же прогона.
 *
 * АКТИВАЦИЯ: модуль активен ТОЛЬКО когда заданы `QA_CONTROL_URL` и
 * `QA_RUN_SEQ` — как и `ControlReporter.active` / `ScreencastEnv.live`. При
 * обычном локальном `playwright test` `attachObserver`/`withObserver` — no-op:
 * НИ ОДИН листенер на `page` не вешается (ноль оверхеда, тот же принцип, что
 * и у `withScreencast`).
 *
 * ЛИМИТЫ (см. {@link CHANNEL_CAPS}) — защита Mongo/панели от заливки при
 * «шумных» страницах: по превышении канал перестаёт слать события и один раз
 * шлёт итоговую заметку КАНАЛОМ CONSOLE (см. {@link buildTruncationNotice}).
 * ⚠️ ОГОВОРКА (известное ограничение архитектуры, сообщено координатору):
 * счётчик лимита живёт в памяти ЭТОГО модуля, то есть ЗА ПРОЦЕСС ВОРКЕРА
 * Playwright, а не глобально за весь прогон. `playwright.config.ts` гоняет
 * стадии прогона с `workers=4` (гостевые проекты) или `workers=1`
 * (авторизованные/custom) — при `workers=4` реальный потолок событий на весь
 * прогон может быть до ×4 от значения в {@link CHANNEL_CAPS} (по одному
 * независимому счётчику на воркер). Кросс-процессный счётчик потребовал бы
 * либо общего файла-лока, либо серверного укорачивания на control-plane —
 * оба варианта за пределами этого пакета (`packages/e2e/*`).
 *
 * SSE: сообщения-фреймы (`phase:"message"`) НЕ перехватываются — это
 * потребовало бы либо буферизации всего тела ответа (`response.body()`,
 * запрещено ТЗ — "do NOT block or buffer whole bodies"), либо отдельной CDP-
 * сессии на `Network.dataReceived` (as в `./screencast`, но там оправдано
 * живым видео; здесь это лишняя сложность ради необязательных данных, см. ТЗ
 * — "message frames optional if cheap"). Минимум по ТЗ выполнен: `open`
 * (по заголовку `content-type`), `close` (на `requestfinished`, с байтами из
 * `request.sizes()` — не блокирует и не дочитывает тело) и `error` (на
 * `requestfailed`).
 */

// ── Типы контракта событий ──────────────────────────────────────────────────

export type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

export interface ConsolePayload {
  level: ConsoleLevel;
  text: string;
  location?: string;
  scenarioId?: string;
}

export interface NetworkPayload {
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
  durationMs?: number;
  failed?: boolean;
  errorText?: string;
  scenarioId?: string;
}

export type SsePhase = "open" | "message" | "error" | "close";

export interface SsePayload {
  url: string;
  phase: SsePhase;
  eventName?: string;
  dataPreview?: string;
  bytes?: number;
  scenarioId?: string;
}

export type ObserverEvent =
  | { type: "console"; ts: number; payload: ConsolePayload }
  | { type: "network"; ts: number; payload: NetworkPayload }
  | { type: "sse"; ts: number; payload: SsePayload };

// ── Конфигурация из env ──────────────────────────────────────────────────────

/** Разобранная конфигурация захвата (см. докстринг модуля про активацию). */
export interface ObserveEnv {
  /** `true`, только если заданы и `controlUrl`, и `runSeq` — иначе no-op. */
  active: boolean;
  controlUrl: string;
  internalSecret: string;
  runSeq: string;
}

/**
 * Прочитать конфигурацию захвата из env (по умолчанию `process.env`) — та же
 * триада переменных, что у `ControlReporter`/`resolveScreencastEnv`.
 *
 * @param env Словарь переменных окружения.
 * @returns Разобранная конфигурация: `active`/`controlUrl`/`internalSecret`/`runSeq`.
 */
export function resolveObserveEnv(
  env: NodeJS.ProcessEnv = process.env,
): ObserveEnv {
  const controlUrl = (env.QA_CONTROL_URL ?? "").trim();
  const runSeq = (env.QA_RUN_SEQ ?? "").trim();
  return {
    active: controlUrl !== "" && runSeq !== "",
    controlUrl,
    internalSecret: (env.QA_INTERNAL_SECRET ?? "").trim(),
    runSeq,
  };
}

// ── Чистые функции маппинга/сэмплинга (юнит-тестируемые без браузера) ───────

/**
 * Playwright `ConsoleMessage.type()` → уровень контракта наблюдаемости.
 * Известные 4 уровня — прямое соответствие; служебные типы Chromium DevTools
 * (`dir`/`table`/`group*`/`assert`/`trace`/`count`/`timeEnd`/...) — как `log`.
 *
 * @param type Значение `msg.type()`.
 * @returns Один из 4 уровней контракта.
 */
export function mapConsoleLevel(type: string): ConsoleLevel {
  switch (type) {
    case "error":
      return "error";
    case "warning":
      return "warn";
    case "info":
      return "info";
    case "debug":
      return "debug";
    default:
      return "log";
  }
}

/**
 * `true`, если `content-type` ответа — SSE-поток (`text/event-stream`,
 * параметры вроде `; charset=utf-8` игнорируются, регистр не важен).
 *
 * @param contentType Заголовок `content-type` ответа (может отсутствовать).
 */
export function isSseContentType(contentType: string | undefined): boolean {
  if (contentType === undefined || contentType === "") return false;
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return mime === "text/event-stream";
}

/** Типы ресурсов, которые ВСЕГДА попадают в канал `network` (интерактивная сеть). */
const ALWAYS_CAPTURE_RESOURCE_TYPES = new Set([
  "xhr",
  "fetch",
  "document",
  "eventsource",
  "websocket",
]);

/** Вход сэмплинга сетевого события (см. {@link shouldCaptureNetwork}). */
export interface NetworkSampleInput {
  resourceType: string;
  status?: number;
  failed: boolean;
}

/**
 * Решает, попадает ли сетевой обмен в канал `network`, чтобы не заливать
 * control-plane статикой (картинки/шрифты/css с обычным 2xx-ответом).
 *
 * Всегда включаем: XHR/fetch/document/eventsource/websocket, ЛЮБОЙ отказ
 * (`failed`), и ЛЮБОЙ не-2xx статус (сигнал проблемы даже у статики).
 * Дропаем: статика (image/font/stylesheet/media/script/manifest/other) с
 * обычным 2xx-ответом и без отказа.
 *
 * @param input Тип ресурса/статус/признак отказа.
 * @returns `true`, если событие стоит отправки в канал `network`.
 */
export function shouldCaptureNetwork(input: NetworkSampleInput): boolean {
  if (input.failed) return true;
  if (ALWAYS_CAPTURE_RESOURCE_TYPES.has(input.resourceType)) return true;
  if (
    input.status !== undefined &&
    (input.status < 200 || input.status >= 300)
  ) {
    return true;
  }
  return false;
}

/** Лимиты каналов (см. оговорку "за процесс воркера" в докстринге модуля). */
export const CHANNEL_CAPS = {
  console: 500,
  network: 800,
  sse: 300,
} as const;

export type ObserverChannel = keyof typeof CHANNEL_CAPS;

/** Состояние счётчика лимита одного канала (см. {@link takeCapSlot}). */
export interface CapState {
  count: number;
  cutNoticeSent: boolean;
}

/** Свежее состояние счётчика лимита (нулевое, заметка ещё не отправлена). */
export function createCapState(): CapState {
  return { count: 0, cutNoticeSent: false };
}

/** Итог попытки занять слот лимита канала (см. {@link takeCapSlot}). */
export type CapDecision = "emit" | "emit-and-notice" | "drop";

/**
 * Пробует «занять» слот лимита канала — вызывать на КАЖДОЕ событие канала
 * ПЕРЕД отправкой.
 *
 * Пока лимит не исчерпан — `"emit"` (счётчик инкрементируется). Ровно на
 * событии, переводящем канал ЗА лимит, — одноразово `"emit-and-notice"`
 * (само событие-триггер отбрасывается и заменяется итоговой заметкой, см.
 * {@link buildTruncationNotice}); дальше канал молчит — `"drop"`.
 *
 * @param state Состояние канала (мутируется).
 * @param limit Лимит канала (см. {@link CHANNEL_CAPS}).
 */
export function takeCapSlot(state: CapState, limit: number): CapDecision {
  if (state.cutNoticeSent) return "drop";
  if (state.count >= limit) {
    state.cutNoticeSent = true;
    return "emit-and-notice";
  }
  state.count += 1;
  return "emit";
}

/**
 * Строит итоговую заметку об обрезании канала — ВСЕГДА событие типа
 * `console` (даже если обрезался `network`/`sse`), ровно по формату ТЗ:
 * «(обрезано: превышен лимит N событий канала X)».
 *
 * @param channel Канал, у которого исчерпан лимит.
 * @param limit Лимит этого канала.
 * @param ts Метка времени события (мс, `Date.now()`).
 */
export function buildTruncationNotice(
  channel: ObserverChannel,
  limit: number,
  ts: number,
): Extract<ObserverEvent, { type: "console" }> {
  return {
    type: "console",
    ts,
    payload: {
      level: "warn",
      text: `(обрезано: превышен лимит ${limit} событий канала ${channel})`,
    },
  };
}

/** Максимальная длина текстовых полей в одном событии (защита размера дока в Mongo). */
const MAX_TEXT_LEN = 2000;

/**
 * Обрезает текст до {@link MAX_TEXT_LEN} символов (с маркером обрезки) —
 * страховка от гигантских console.log/JSON-дампов/трейсов ошибок,
 * раздувающих документ прогона в Mongo.
 *
 * @param text Исходный текст.
 * @param max Максимальная длина (по умолчанию {@link MAX_TEXT_LEN}).
 */
export function truncateText(text: string, max = MAX_TEXT_LEN): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// ── Буферизованная отправка на control-plane (batched sink) ────────────────

/** Не чаще какого интервала (мс) шлём накопленный батч — компромисс живости/нагрузки. */
const FLUSH_INTERVAL_MS = 1000;

/** Таймаут одного POST — не даём фоновому запросу зависнуть навсегда. */
const POST_TIMEOUT_MS = 5000;

/** Синк приёма событий наблюдаемости — накапливает и батчит отправку. */
export interface ObserverSink {
  pushConsole(payload: ConsolePayload, ts?: number): void;
  pushNetwork(payload: NetworkPayload, ts?: number): void;
  pushSse(payload: SsePayload, ts?: number): void;
  /** Принудительный флаш накопленного + остановка периодического таймера. */
  stop(): Promise<void>;
}

const NOOP_SINK: ObserverSink = {
  pushConsole: () => {},
  pushNetwork: () => {},
  pushSse: () => {},
  stop: async () => {},
};

/**
 * Заводит буферизованный синк отправки событий наблюдаемости на
 * control-plane. No-op вне `env.active` (см. докстринг модуля).
 *
 * Батчинг: события копятся в памяти и шлются одним POST не чаще раза в
 * {@link FLUSH_INTERVAL_MS}, а также принудительно из `stop()` (конец теста)
 * — тот же приём, что `queueStepEnd`/`flushStepEnds` у `ControlReporter`.
 *
 * Лимиты — через {@link takeCapSlot}/{@link CHANNEL_CAPS}: на превышении
 * канал перестаёт копить события, вместо события-триггера в буфер уходит
 * ОДНА заметка {@link buildTruncationNotice} (не через сам канал — заметка
 * канала-триггера не расходует лимит канала `console`, это административное
 * сообщение вне обычного сэмплинга).
 *
 * 409/404 (прогон уже не `running`/не найден): фиксируем и дальше НЕ шлём —
 * ни новых событий в буфер (см. `pushChecked`), ни новых POST — тест не
 * роняем, репортер и так закончил работу с control-plane. Сетевые
 * ошибки/таймаут — глотаются молча (fire-and-forget, как везде в пакете).
 *
 * @param env Конфигурация захвата (URL/секрет/номер прогона control-plane).
 */
export function createObserverSink(env: ObserveEnv): ObserverSink {
  if (!env.active) return NOOP_SINK;

  const buffer: ObserverEvent[] = [];
  const caps: Record<ObserverChannel, CapState> = {
    console: createCapState(),
    network: createCapState(),
    sse: createCapState(),
  };
  let stopped = false;
  // true после 409/404 — прогон уже не running (или не найден): дальше
  // молча ничего не копим и не шлём (см. докстринг функции).
  let dropRemaining = false;

  function pushChecked(
    channel: ObserverChannel,
    build: (ts: number) => ObserverEvent,
    ts: number,
  ): void {
    if (stopped || dropRemaining) return;
    const decision = takeCapSlot(caps[channel], CHANNEL_CAPS[channel]);
    if (decision === "drop") return;
    if (decision === "emit-and-notice") {
      buffer.push(buildTruncationNotice(channel, CHANNEL_CAPS[channel], ts));
      return;
    }
    buffer.push(build(ts));
  }

  async function flush(): Promise<void> {
    if (buffer.length === 0 || dropRemaining) return;
    const batch = buffer.splice(0, buffer.length);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (env.internalSecret !== "") {
        headers["x-internal-secret"] = env.internalSecret;
      }
      const res = await fetch(
        `${env.controlUrl}/api/v1/qa/internal/runs/${env.runSeq}/events`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(batch),
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        },
      );
      if (res.status === 409 || res.status === 404) {
        // Прогон уже завершён/не найден — дальше не копим и не шлём.
        dropRemaining = true;
      }
    } catch {
      // Синк НИКОГДА не роняет тест: сетевые ошибки/таймаут глотаются молча.
    }
  }

  const timer: ReturnType<typeof setInterval> = setInterval(() => {
    void flush();
  }, FLUSH_INTERVAL_MS);
  // Не держим процесс воркера живым только из-за этого таймера.
  (timer as unknown as { unref?: () => void }).unref?.();

  return {
    pushConsole: (payload, ts = Date.now()) =>
      pushChecked("console", (t) => ({ type: "console", ts: t, payload }), ts),
    pushNetwork: (payload, ts = Date.now()) =>
      pushChecked("network", (t) => ({ type: "network", ts: t, payload }), ts),
    pushSse: (payload, ts = Date.now()) =>
      pushChecked("sse", (t) => ({ type: "sse", ts: t, payload }), ts),
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await flush();
    },
  };
}

// ── Подключение к странице теста ────────────────────────────────────────────

/** Узкий срез `TestInfo`, нужный для обогащения событий `scenarioId`. */
type ScenarioSource = Pick<TestInfo, "annotations">;

/** id сценария каталога из аннотации `scenario-id` (см. `custom-scenarios.spec.ts`). */
function scenarioIdFrom(source: ScenarioSource): string | undefined {
  return source.annotations.find((a) => a.type === "scenario-id")
    ?.description;
}

/** Хендл подключённого наблюдателя. */
export interface ObserverHandle {
  /** Снимает листенеры со страницы и делает финальный флаш буфера. */
  stop(): Promise<void>;
}

const NOOP_HANDLE: ObserverHandle = { stop: async () => {} };

/**
 * Подключает наблюдение (console/network/sse) к странице теста и шлёт
 * события через {@link createObserverSink}. No-op вне `env.active` — НИ ОДИН
 * листенер не вешается (см. докстринг модуля).
 *
 * Слушатели:
 *  - `console` — ВСЕ уровни (см. {@link mapConsoleLevel}); НЕ трогает
 *    существующий сбор `errors[]` в `createStepContext` — это отдельный,
 *    дополнительный канал для вкладки наблюдаемости;
 *  - `request`/`response`/`requestfailed` — сетевые события (см.
 *    {@link shouldCaptureNetwork}). `durationMs` берётся из
 *    `request.timing().responseStart` (не блокирует — это уже случившиеся
 *    тайминги CDP), с фолбэком на wall-clock (`request`→`response`/
 *    `requestfailed`) — тайминг недоступен при отказе;
 *  - `response` (по `content-type: text/event-stream`) → sse `open`;
 *    `requestfinished` того же запроса → sse `close` (+ `bytes` из
 *    `request.sizes()`, уже посчитанные CDP-метаданные — не блокирует и не
 *    буферизует тело); `requestfailed` того же запроса → sse `error`.
 *
 * @param page Страница текущего теста.
 * @param testInfo Тест-инфо (для обогащения событий `scenarioId`).
 * @param env Конфигурация захвата (по умолчанию читается из `process.env`).
 * @returns Хендл остановки (снимает листенеры + финальный флаш).
 */
export function attachObserver(
  page: Page,
  testInfo: ScenarioSource,
  env: ObserveEnv = resolveObserveEnv(),
): ObserverHandle {
  if (!env.active) return NOOP_HANDLE;

  const sink = createObserverSink(env);
  const requestStartedAt = new WeakMap<Request, number>();
  const sseRequests = new WeakSet<Request>();
  // Незавершённые lookups `request.sizes()` (см. `onRequestFinished`) — их
  // нужно дождаться в `stop()`, иначе финальный флаш может уйти РАНЬШЕ, чем
  // асинхронный `.then()` успеет положить sse `close` в буфер (реальная гонка:
  // тест заканчивается сразу после того, как стрим долистал до конца).
  const pendingAsync: Promise<void>[] = [];

  function withScenario<T extends object>(payload: T): T & { scenarioId?: string } {
    const scenarioId = scenarioIdFrom(testInfo);
    return scenarioId !== undefined ? { ...payload, scenarioId } : payload;
  }

  const onConsole = (msg: ConsoleMessage): void => {
    const loc = msg.location();
    sink.pushConsole(
      withScenario({
        level: mapConsoleLevel(msg.type()),
        text: truncateText(msg.text()),
        ...(loc.url !== ""
          ? { location: `${loc.url}:${loc.lineNumber}:${loc.columnNumber}` }
          : {}),
      }),
    );
  };

  const onRequest = (request: Request): void => {
    requestStartedAt.set(request, Date.now());
  };

  const onResponse = (response: Response): void => {
    const request = response.request();
    const resourceType = request.resourceType();
    const status = response.status();
    const contentType = response.headers()["content-type"];

    if (isSseContentType(contentType)) {
      sseRequests.add(request);
      sink.pushSse(withScenario({ url: response.url(), phase: "open" }));
    }

    if (!shouldCaptureNetwork({ resourceType, status, failed: false })) return;

    const timing = request.timing();
    const startedAt = requestStartedAt.get(request);
    const durationMs =
      timing.responseStart >= 0
        ? Math.round(timing.responseStart)
        : startedAt !== undefined
          ? Date.now() - startedAt
          : undefined;

    sink.pushNetwork(
      withScenario({
        method: request.method(),
        url: response.url(),
        status,
        resourceType,
        ...(durationMs !== undefined ? { durationMs } : {}),
      }),
    );
  };

  const onRequestFailed = (request: Request): void => {
    const resourceType = request.resourceType();
    const failure = request.failure();
    const startedAt = requestStartedAt.get(request);
    const durationMs =
      startedAt !== undefined ? Date.now() - startedAt : undefined;

    if (sseRequests.has(request)) {
      sseRequests.delete(request);
      sink.pushSse(
        withScenario({
          url: request.url(),
          phase: "error",
          ...(failure?.errorText
            ? { dataPreview: truncateText(failure.errorText, 500) }
            : {}),
        }),
      );
    }

    // ПРИМЕЧАНИЕ: если `response` уже приходил (заголовки получены, напр.
    // SSE-поток открылся), а ПОТОМ соединение оборвалось — здесь всё равно
    // шлём вторую, отдельную сетевую запись (failed:true). Это два РАЗНЫХ
    // браузерных события с разницей во времени (как `open`/`close`/`error` в
    // канале sse), а не одна и та же запись — сознательно не дедуплицируем.
    sink.pushNetwork(
      withScenario({
        method: request.method(),
        url: request.url(),
        resourceType,
        failed: true,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(failure?.errorText
          ? { errorText: truncateText(failure.errorText, 500) }
          : {}),
      }),
    );
  };

  // Только для закрытия SSE-потока (bytes+close), см. докстринг модуля про
  // причину третьего листенера сверх request/response/requestfailed из ТЗ.
  const onRequestFinished = (request: Request): void => {
    if (!sseRequests.has(request)) return;
    sseRequests.delete(request);
    const done = request
      .sizes()
      .then((sizes) => {
        sink.pushSse(
          withScenario({
            url: request.url(),
            phase: "close",
            bytes: sizes.responseBodySize,
          }),
        );
      })
      .catch(() => {
        sink.pushSse(withScenario({ url: request.url(), phase: "close" }));
      });
    pendingAsync.push(done);
  };

  page.on("console", onConsole);
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onRequestFailed);
  page.on("requestfinished", onRequestFinished);

  return {
    stop: async () => {
      page.off("console", onConsole);
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("requestfailed", onRequestFailed);
      page.off("requestfinished", onRequestFinished);
      // Дожидаемся всех в моменте не завершившихся `request.sizes()` (sse
      // close), иначе финальный флаш ниже мог бы уйти без них (см. комментарий
      // у `pendingAsync` выше). allSettled — лукапы уже сами глотают свои ошибки
      // (`.catch`), но allSettled лишний раз не бросит, даже если что-то не так.
      await Promise.allSettled(pendingAsync);
      await sink.stop();
    },
  };
}

/**
 * Обвязка для оверрайда `page` в web.ts/admin.ts/telegram.ts — тот же приём,
 * что `withScreencast`: подключает наблюдение ПЕРЕД тем, как отдать страницу
 * тесту (`use`), и отцепляет ПОСЛЕ (try/finally — снимается даже при падении
 * теста). No-op вне `env.active` — обычный прогон не платит ничего сверх
 * вызова `attachObserver` (который сразу возвращает no-op хендл).
 *
 * @param page Страница текущего теста, уже подготовленная вызывающей фикстурой.
 * @param testInfo Тест-инфо текущего теста (для `scenarioId` в событиях).
 * @param use Функция `use` из фикстуры `page`.
 * @param env Конфигурация захвата (по умолчанию читается из `process.env`).
 */
export async function withObserver(
  page: Page,
  testInfo: ScenarioSource,
  use: (page: Page) => Promise<void>,
  env: ObserveEnv = resolveObserveEnv(),
): Promise<void> {
  const handle = attachObserver(page, testInfo, env);
  try {
    await use(page);
  } finally {
    await handle.stop();
  }
}

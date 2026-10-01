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
 *       durationMs?, failed?, errorText?, scenarioId?, reqHeaders?,
 *       respHeaders?, reqBodyPreview?, respBodyPreview? } }` — 4 последних
 *       поля добавлены задачей #41 (F12-детали, см. отдельный абзац ниже);
 *       control-plane их уже принимает как опциональный passthrough
 *       (`packages/control/src/runner/events.ts`), маскировка секретов —
 *       целиком на этой (e2e) стороне.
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
 *
 * F12-ДЕТАЛИ СЕТИ (задача #41 — "капча F12", вторая половина захвата сети):
 * для КАЖДОЙ уже отобранной {@link shouldCaptureNetwork} записи (сэмплинг НЕ
 * расширяется) дополнительно подтягиваются заголовки запроса/ответа
 * (`request.allHeaders()` / `response.allHeaders()`) и превью тел
 * (`request.postData()` / `response.text()`, последнее — только для
 * `content-type` json/text, кроме `event-stream`, и разумного
 * `content-length`). Всё — БЕЗ исключения ЛУЧШЕЕ УСИЛИЕ: любая ошибка/таймаут
 * ({@link ENRICHMENT_TIMEOUT_MS}) молча даёт `undefined`, тест НИКОГДА не
 * падает и не виснет из-за этого. ⚠️ ГЛАВНОЕ: секретные заголовки
 * (`authorization`/`cookie`/`set-cookie`/токены/`x-internal-secret` и т.п.) и
 * похожие на секреты значения внутри тела МАСКИРУЮТСЯ ДО отправки на
 * control-plane — см. {@link maskHeaders}/{@link maskBodyPreview} и константы
 * рядом с ними (единственное место, где решается, что считается секретом).
 *
 * Порядок событий НЕ меняется: базовая запись сети (как было — method/url/
 * status/...) кладётся в буфер СИНХРОННО, тем же вызовом `sink.pushNetwork`,
 * что и раньше. F12-детали дозаполняются АСИНХРОННО — тем же самым объектом
 * `payload` (мутация по ссылке, которую возвращает `pushNetwork`), уже ПОСЛЕ
 * того как заголовки/тело успели прочитаться, но раньше, чем `stop()`
 * форсирует финальный флаш (ждём через `pendingAsync`, тот же приём, что и у
 * sse `close`). Если батч почему-то улетел раньше (лимит канала?) — F12-
 * детали для этой конкретной записи просто не попадут (сама запись это
 * переживает: метод/URL/статус уже были в ней с самого начала).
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
  /** F12-детали (#41): заголовки запроса, УЖЕ маскированные (см. {@link maskHeaders}). */
  reqHeaders?: Record<string, string>;
  /** F12-детали (#41): заголовки ответа, УЖЕ маскированные (см. {@link maskHeaders}). */
  respHeaders?: Record<string, string>;
  /** F12-детали (#41): превью тела запроса (best-effort, см. {@link buildBodyPreview}). */
  reqBodyPreview?: string;
  /** F12-детали (#41): превью тела ответа (best-effort, см. {@link buildBodyPreview}). */
  respBodyPreview?: string;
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

// ── F12-детали сети: маскировка заголовков/тел (задача #41) ────────────────
//
// Всё в этой секции — ЧИСТЫЕ функции (без браузера/сети/времени), см. их
// юнит-тесты в `../__tests__/observe.test.ts`. Единственное место в модуле,
// где решается, что считается "секретом" — держим правила в одном месте.

/** Маркер маскированного значения — секрет заменяется на него ЦЕЛИКОМ. */
export const MASKED_VALUE = "«masked»";

/**
 * Точные имена заголовков (регистр не важен), которые маскируются ВСЕГДА.
 * `set-cookie` — явное требование ТЗ ("esp. set-cookie"): `response.headers()`
 * его по документации Playwright не отдаёт (только `allHeaders()` отдаёт), но
 * мы читаем именно `allHeaders()` (см. {@link safeAllHeaders}), поэтому
 * `set-cookie` реально может прийти и обязан маскироваться.
 */
const SECRET_HEADER_NAMES = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "x-internal-secret",
  "x-service-token",
  "x-api-key",
  "x-auth-token",
]);

/**
 * Доп. эвристика имени заголовка — слово token/secret/password/passwd/
 * api(-|_)key/auth/session на границе имени (начало строки или после `-`/`_`),
 * подстраховка для нестандартных заголовков сверх точного списка выше
 * (напр. `x-csrf-token`, `x-session-id`, `www-authenticate`).
 */
const SECRET_HEADER_PATTERN =
  /(^|[-_])(token|secret|password|passwd|api[-_]?key|auth|session)/i;

/**
 * `true`, если заголовок с таким именем нужно маскировать — см.
 * {@link SECRET_HEADER_NAMES} / {@link SECRET_HEADER_PATTERN}.
 *
 * @param name Имя заголовка (в любом регистре).
 */
export function isSecretHeaderName(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_HEADER_NAMES.has(lower) || SECRET_HEADER_PATTERN.test(lower);
}

/** Потолок числа заголовков в одной карте — защита размера дока в Mongo. */
const MAX_HEADERS_PER_MAP = 40;

/**
 * Маскирует секретные заголовки в карте `{имя: значение}` и ограничивает
 * число записей {@link MAX_HEADERS_PER_MAP} (лишние — молча отбрасываются,
 * порядок — как в исходном объекте). НЕ секретные заголовки — как есть.
 * `undefined`/пустая карта на входе → `undefined` на выходе (чтобы поле не
 * попадало в payload вовсе — так дешевле для передачи и хранения).
 *
 * @param headers Заголовки запроса/ответа (может отсутствовать).
 * @param maxHeaders Потолок числа заголовков (по умолчанию {@link MAX_HEADERS_PER_MAP}).
 */
export function maskHeaders(
  headers: Record<string, string> | undefined,
  maxHeaders = MAX_HEADERS_PER_MAP,
): Record<string, string> | undefined {
  if (headers === undefined) return undefined;
  const entries = Object.entries(headers).slice(0, maxHeaders);
  if (entries.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    out[name] = isSecretHeaderName(name) ? MASKED_VALUE : value;
  }
  return out;
}

/**
 * Имена ключей ТЕЛА, значения которых маскируются в {@link maskBodyPreview}
 * (JSON и form-стиль) — ровно список из ТЗ задачи #41.
 */
const BODY_SECRET_KEYS =
  "password|token|secret|access_token|refresh_token|api_key|otp|code";

/** JSON-стиль, строковое значение: `"key":"value"` (экранированные кавычки внутри — учтены). */
const JSON_QUOTED_VALUE_RE = new RegExp(
  `("(?:${BODY_SECRET_KEYS})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`,
  "gi",
);

/** JSON-стиль, примитив без кавычек: `"key":123` / `true` / `false` / `null`. */
const JSON_UNQUOTED_VALUE_RE = new RegExp(
  `("(?:${BODY_SECRET_KEYS})"\\s*:\\s*)(-?\\d+(?:\\.\\d+)?|true|false|null)(?=[,}\\]\\s]|$)`,
  "gi",
);

/** Form-urlencoded стиль: `key=value` (значение — до следующего `&` или конца строки). */
const FORM_VALUE_RE = new RegExp(`\\b(?:${BODY_SECRET_KEYS})=[^&]*`, "gi");

/**
 * Маскирует секретные значения в превью тела запроса/ответа — ЛУЧШЕЕ УСИЛИЕ:
 * строковый регекс без парсинга JSON/form-структуры (см. {@link BODY_SECRET_KEYS}
 * за список ключей). НЕ гарантия для нестандартных/вложенных форматов —
 * покрывает распространённые случаи (плоский JSON, form-urlencoded).
 *
 * @param raw Сырой текст тела (масштаб входа — забота вызывающей стороны,
 *   см. {@link buildBodyPreview}).
 */
export function maskBodyPreview(raw: string): string {
  return raw
    .replace(
      JSON_QUOTED_VALUE_RE,
      (_match, prefix: string) => `${prefix}"${MASKED_VALUE}"`,
    )
    .replace(
      JSON_UNQUOTED_VALUE_RE,
      (_match, prefix: string) => `${prefix}"${MASKED_VALUE}"`,
    )
    .replace(FORM_VALUE_RE, (match: string) => {
      const eq = match.indexOf("=");
      return `${match.slice(0, eq)}=${MASKED_VALUE}`;
    });
}

/** Максимальная длина итогового превью тела в событии (символов). */
const BODY_PREVIEW_MAX_LEN = 1000;

/**
 * Потолок длины сырого текста, над которым гоняются регексы маскировки —
 * защита от лишней CPU-работы на огромных телах (напр. multipart-аплоад в
 * base64 на много МБ). Итоговое превью всё равно ≤{@link BODY_PREVIEW_MAX_LEN}
 * символов, поэтому секрет, расположенный ПОСЛЕ этого потолка, в превью и так
 * никогда бы не попал — маскировать его незачем.
 */
const MASK_INPUT_CAP = 20_000;

/**
 * Строит итоговое превью тела запроса/ответа: обрезка сырого текста до
 * {@link MASK_INPUT_CAP} (защита от лишней работы регексов) → МАСКИРОВКА
 * секретов ({@link maskBodyPreview}) → обрезка до {@link BODY_PREVIEW_MAX_LEN}
 * символов ({@link truncateText}). Порядок принципиален: маскируем ДО финальной
 * обрезки, иначе секрет, попавший ровно на границу обрезки, утёк бы частично
 * (первыми N символами) в хранимое превью.
 *
 * @param raw Сырой текст тела (`request.postData()` / `response.text()`).
 */
export function buildBodyPreview(raw: string): string {
  const bounded =
    raw.length > MASK_INPUT_CAP ? raw.slice(0, MASK_INPUT_CAP) : raw;
  return truncateText(maskBodyPreview(bounded), BODY_PREVIEW_MAX_LEN);
}

/** Потолок `content-length` ответа для попытки прочитать `respBodyPreview` (байты). */
const MAX_RESP_BODY_CONTENT_LENGTH = 20 * 1024;

/**
 * `true`, если по заголовкам ответа стоит ПОПРОБОВАТЬ прочитать
 * `respBodyPreview`: `content-type` содержит `json` или `text` (но НЕ
 * `event-stream` — SSE-потоки этот канал не читает, см. докстринг модуля),
 * и `content-length` (если известен) не превышает
 * {@link MAX_RESP_BODY_CONTENT_LENGTH}. Сам вызов `response.text()` — ВСЕГДА
 * дополнительно в try/catch у вызывающей стороны (тело может быть
 * недоступно/уже потреблено) — эта функция только фильтр ДО попытки.
 *
 * @param headers Заголовки ответа (ключи в нижнем регистре, как отдаёт Playwright).
 */
export function isRespBodyPreviewEligible(
  headers: Record<string, string>,
): boolean {
  const contentType = headers["content-type"];
  if (contentType === undefined) return false;
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (mime === "" || mime.includes("event-stream")) return false;
  if (!(mime.includes("json") || mime.includes("text"))) return false;
  const lengthHeader = headers["content-length"];
  if (lengthHeader !== undefined) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > MAX_RESP_BODY_CONTENT_LENGTH) {
      return false;
    }
  }
  return true;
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
  /**
   * Возвращает ТУ ЖЕ ссылку на `payload`, что была передана, если запись
   * реально легла в буфер — вызывающая сторона может позже ДОЗАПОЛНИТЬ её
   * F12-деталями мутацией (см. {@link attachObserver}/`enrichNetworkPayload`,
   * задача #41). `undefined` — если событие не попало в буфер (no-op синк,
   * лимит канала, синк уже остановлен): мутировать в этом случае нечего.
   */
  pushNetwork(payload: NetworkPayload, ts?: number): NetworkPayload | undefined;
  pushSse(payload: SsePayload, ts?: number): void;
  /** Принудительный флаш накопленного + остановка периодического таймера. */
  stop(): Promise<void>;
}

const NOOP_SINK: ObserverSink = {
  pushConsole: () => {},
  pushNetwork: () => undefined,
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

  /**
   * Как {@link pushChecked}, но специально для канала `network` — в отличие
   * от console/sse, вызывающей стороне (см. `enrichNetworkPayload` в
   * {@link attachObserver}) нужна ссылка на РЕАЛЬНО сохранённый `payload`,
   * чтобы дозаполнить его F12-деталями позже (см. докстринг {@link ObserverSink.pushNetwork}).
   */
  function pushNetworkChecked(
    payload: NetworkPayload,
    ts: number,
  ): NetworkPayload | undefined {
    if (stopped || dropRemaining) return undefined;
    const decision = takeCapSlot(caps.network, CHANNEL_CAPS.network);
    if (decision === "drop") return undefined;
    if (decision === "emit-and-notice") {
      buffer.push(buildTruncationNotice("network", CHANNEL_CAPS.network, ts));
      return undefined;
    }
    buffer.push({ type: "network", ts, payload });
    return payload;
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
    pushNetwork: (payload, ts = Date.now()) => pushNetworkChecked(payload, ts),
    pushSse: (payload, ts = Date.now()) =>
      pushChecked("sse", (t) => ({ type: "sse", ts: t, payload }), ts),
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await flush();
    },
  };
}

// ── F12-детали сети: асинхронное обогащение (не чистые функции) ────────────
//
// Ниже — единственные НЕ чистые части задачи #41 (промисы/таймеры), сама
// маскировка живёт выше как чистые функции. Всё здесь — ЛУЧШЕЕ УСИЛИЕ: любая
// ошибка/таймаут глотается молча, `enrichNetworkPayload` НИКОГДА не бросает
// (иначе повисший в `pendingAsync` `Promise.allSettled` в `stop()` всё равно
// бы не упал, но обогащение конкретной записи просто не случилось бы —
// сформулировано явно, чтобы не полагаться на побочный эффект `allSettled`).

/** Таймаут на один асинхронный шаг обогащения сети (заголовки/тело). */
const ENRICHMENT_TIMEOUT_MS = 3000;

/**
 * Оборачивает промис таймаутом — обогащение сети (заголовки/тело) НЕ должно
 * зависнуть навсегда и заблокировать финальный флаш в `stop()` (см.
 * `pendingAsync`). Таймаут ИЛИ ошибка исходного промиса → `undefined`, сама
 * функция никогда не бросает.
 *
 * @param promise Асинхронная операция (напр. `response.text()`).
 * @param ms Таймаут в мс (по умолчанию {@link ENRICHMENT_TIMEOUT_MS}).
 */
async function withTimeout<T>(
  promise: Promise<T>,
  ms = ENRICHMENT_TIMEOUT_MS,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    });
    // Не держим процесс воркера живым только из-за этого таймера.
    (timer as unknown as { unref?: () => void })?.unref?.();
    return await Promise.race([promise, timeout]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Читает ВСЕ заголовки запроса/ответа (`allHeaders()` — в отличие от
 * синхронного `headers()`, включает cookie-связанные заголовки, что и нужно
 * для честной F12-картины и для проверки маскировки `cookie`/`set-cookie`) —
 * best-effort: ошибка/таймаут (см. {@link withTimeout}) → `undefined`, не бросает.
 *
 * @param source Запрос или ответ Playwright (у обоих есть `allHeaders()`).
 */
async function safeAllHeaders(source: {
  allHeaders(): Promise<Record<string, string>>;
}): Promise<Record<string, string> | undefined> {
  try {
    return await withTimeout(source.allHeaders());
  } catch {
    // `source.allHeaders` может отсутствовать (напр. в тестовых фейках) —
    // тогда вызов бросает СИНХРОННО ещё до входа в `withTimeout`.
    return undefined;
  }
}

/**
 * Превью тела запроса (best-effort) — `request.postData()` синхронный и
 * обычно не бросает, но фейки/нестандартные реализации `Request` — могут;
 * `null`/пустая строка (тела нет) → `undefined`.
 *
 * @param request Запрос Playwright.
 */
function buildReqBodyPreview(request: Request): string | undefined {
  try {
    const raw = request.postData();
    return raw !== null && raw !== "" ? buildBodyPreview(raw) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Превью тела ответа (best-effort) — вызывающая сторона уже проверила
 * {@link isRespBodyPreviewEligible} по заголовкам; здесь — сам вызов
 * `response.text()` В ТАЙМАУТЕ и try/catch (тело может быть недоступно/уже
 * потреблено страницей — это НЕ ошибка, просто пропускаем).
 *
 * @param response Ответ Playwright.
 */
async function readRespBodyPreview(
  response: Response,
): Promise<string | undefined> {
  let text: string | undefined;
  try {
    text = await withTimeout(response.text());
  } catch {
    return undefined;
  }
  return text !== undefined && text !== "" ? buildBodyPreview(text) : undefined;
}

/**
 * Дозаполняет УЖЕ отправленный в буфер объект `target` (та же ссылка, что
 * вернул `sink.pushNetwork`, см. {@link ObserverSink.pushNetwork}) F12-
 * деталями: `reqHeaders`/`reqBodyPreview` всегда (есть `request`), `respHeaders`/
 * `respBodyPreview` — только если был `response` (для записи из `requestfailed`
 * без предшествующего ответа его нет). Мутация — потому что базовая запись
 * сети уже синхронно лежит в буфере (порядок событий не меняется), а F12-
 * детали дописываются в неё позже, как только асинхронное чтение завершится
 * (см. F12-абзац в докстринге модуля). НИКОГДА не бросает.
 *
 * @param target Объект payload сетевого события (мутируется).
 * @param request Запрос, породивший событие.
 * @param response Ответ (если событие не из `requestfailed` без ответа).
 */
async function enrichNetworkPayload(
  target: NetworkPayload,
  request: Request,
  response?: Response,
): Promise<void> {
  const reqHeaders = maskHeaders(await safeAllHeaders(request));
  if (reqHeaders !== undefined) target.reqHeaders = reqHeaders;

  const reqBodyPreview = buildReqBodyPreview(request);
  if (reqBodyPreview !== undefined) target.reqBodyPreview = reqBodyPreview;

  if (response === undefined) return;

  const respHeaders = maskHeaders(await safeAllHeaders(response));
  if (respHeaders !== undefined) target.respHeaders = respHeaders;

  if (isRespBodyPreviewEligible(response.headers())) {
    const respBodyPreview = await readRespBodyPreview(response);
    if (respBodyPreview !== undefined) target.respBodyPreview = respBodyPreview;
  }
}

// ── Подключение к странице теста ────────────────────────────────────────────

/** Узкий срез `TestInfo`, нужный для обогащения событий `scenarioId`. */
type ScenarioSource = Pick<TestInfo, "annotations">;

/** id сценария каталога из аннотации `scenario-id` (см. `custom-scenarios.spec.ts`). */
function scenarioIdFrom(source: ScenarioSource): string | undefined {
  return source.annotations.find((a) => a.type === "scenario-id")?.description;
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
 *    `requestfailed`) — тайминг недоступен при отказе. Дополнительно (#41,
 *    F12-детали) асинхронно дозаполняются `reqHeaders`/`respHeaders`/
 *    `reqBodyPreview`/`respBodyPreview` — см. {@link enrichNetworkPayload} и
 *    F12-абзац в докстринге модуля;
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
  // Незавершённые асинхронные хвосты — (а) lookups `request.sizes()` (см.
  // `onRequestFinished`) для sse `close`, (б) обогащение F12-деталями сети
  // (см. `enrichNetworkPayload`, задача #41). Их нужно дождаться в `stop()`,
  // иначе финальный флаш может уйти РАНЬШЕ, чем они успеют доложить данные в
  // буфер (реальная гонка: тест заканчивается сразу после того, как стрим
  // долистал до конца / только что пришёл ответ).
  const pendingAsync: Promise<void>[] = [];

  function withScenario<T extends object>(
    payload: T,
  ): T & { scenarioId?: string } {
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

    const stored = sink.pushNetwork(
      withScenario({
        method: request.method(),
        url: response.url(),
        status,
        resourceType,
        ...(durationMs !== undefined ? { durationMs } : {}),
      }),
    );
    // F12-детали (#41): дозаполняем ТУ ЖЕ запись асинхронно, см. докстринг
    // `enrichNetworkPayload` — не блокирует обработчик и не меняет порядок
    // событий (базовая запись уже синхронно легла в буфер строкой выше).
    if (stored !== undefined) {
      pendingAsync.push(enrichNetworkPayload(stored, request, response));
    }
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
    const stored = sink.pushNetwork(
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
    // F12-детали (#41): для отказа ответа нет — только reqHeaders/reqBodyPreview.
    if (stored !== undefined) {
      pendingAsync.push(enrichNetworkPayload(stored, request));
    }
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

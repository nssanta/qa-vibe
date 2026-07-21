import type { CDPSession, Page } from "@playwright/test";

/**
 * Live-скриншотинг страницы теста через CDP `Page.startScreencast`.
 *
 * Контракт зафиксирован координатором, менять нельзя:
 *  - активна ТОЛЬКО при `process.env.QA_LIVE === '1'` (раннер control-plane
 *    выставляет это для наблюдаемых прогонов) — иначе no-op, ноль оверхеда
 *    на обычные прогоны;
 *  - только Chromium — `Page.startScreencast` это фича протокола Chrome
 *    DevTools, в Firefox/WebKit её нет; на других браузерах тихо не активна;
 *  - кадр шлётся `POST ${QA_CONTROL_URL}/api/v1/qa/internal/runs/${QA_RUN_SEQ}/frame`
 *    с заголовком `X-Internal-Secret` и телом `{ frameNo, ts, dataBase64 }`;
 *    отправка fire-and-forget — сетевые ошибки (в т.ч. таймаут) НЕ должны
 *    ронять/замедлять тест;
 *  - на каждый `Page.screencastFrame` ОБЯЗАТЕЛЬНО сразу шлётся
 *    `Page.screencastFrameAck` (иначе CDP останавливает поток кадров) — даже
 *    если сам кадр дропается троттлингом и на control-plane не уходит.
 *
 * Подключение НЕ отдельной auto-фикстурой на base-тесте (так было раньше и это
 * заставляло Playwright резолвить `page` для КАЖДОГО теста проекта, даже без
 * `QA_LIVE` и даже для спеков, которые вообще не берут `page` из фикстуры) —
 * а хелпером `withScreencast`, встроенным ВНУТРЬ уже существующего оверрайда
 * `page` в `web.ts`/`admin.ts`/`telegram.ts`, сразу после подготовки страницы
 * (cookie-consent/blockAnalytics и т.п.) и перед `use(page)`. Так фикстура
 * `page` по-прежнему резолвится только когда тест её реально запрашивает —
 * честный ноль оверхеда на обычных прогонах и на спеках, которые обходятся
 * без неё.
 *
 * Отсюда же следует важное ограничение (осознанное): live-стрим цепляется
 * ТОЛЬКО к `page` конкретного теста, полученной через фикстуру. Попапы
 * (`context.waitForEvent('page')`) и страницы, поднятые вручную в
 * `beforeAll`/`afterAll` (`browser.newPage()`/`newContext()`, как в
 * `file-in-chat.spec.ts`) — НЕ стримятся, потому что не проходят через
 * оверрайд `page`.
 *
 * Экспортирует также низкоуровневые кусочки (`resolveScreencastEnv`,
 * `attachScreencastToClient`) — специально для юнит-тестов с фейковым
 * CDP-клиентом и замоканным `fetch`, без поднятия настоящего браузера.
 */

/** Параметры `Page.startScreencast` (см. контракт координатора выше). */
const SCREENCAST_PARAMS = {
  format: "jpeg",
  quality: 50,
  maxWidth: 1280,
  maxHeight: 800,
  everyNthFrame: 2,
} as const;

/** Не чаще ~5 кадров/сек уходит на control-plane; лишние кадры CDP дропаются. */
const MIN_FRAME_INTERVAL_MS = 200;

/** Разобранная конфигурация фикстуры (см. `resolveScreencastEnv`). */
export interface ScreencastEnv {
  /** `true`, если прогон наблюдаемый (`QA_LIVE=1`) — иначе фикстура no-op. */
  live: boolean;
  /** База control-plane для отправки кадров (пусто, если прогон не наблюдаемый). */
  controlUrl: string;
  /** Секрет `X-Internal-Secret` (может быть пустым, если раннер его не задал). */
  internalSecret: string;
  /** Номер прогона (`QA_RUN_SEQ`), подставляется в путь эндпоинта кадров. */
  runSeq: string;
}

/**
 * Прочитать конфигурацию фикстуры из env (по умолчанию — `process.env`).
 *
 * Чистая функция (как `resolveProfile` в `../env`): не кэширует значения на
 * уровне модуля, поэтому юнит-тесты передают явный словарь и не зависят от
 * порядка импортов/кэша ES-модулей.
 *
 * @param env Словарь переменных окружения.
 * @returns Разобранная конфигурация: `live`/`controlUrl`/`internalSecret`/`runSeq`.
 */
export function resolveScreencastEnv(
  env: NodeJS.ProcessEnv = process.env,
): ScreencastEnv {
  return {
    live: env.QA_LIVE === "1",
    controlUrl: (env.QA_CONTROL_URL ?? "").trim(),
    internalSecret: (env.QA_INTERNAL_SECRET ?? "").trim(),
    runSeq: (env.QA_RUN_SEQ ?? "").trim(),
  };
}

/** Тело кадра, отправляемого на control-plane. */
interface FramePayload {
  frameNo: number;
  ts: number;
  dataBase64: string;
}

/**
 * Минимальный срез CDP-сессии, нужный для screencast.
 *
 * Сужение до `send`/`on`/`off`/`detach` позволяет юнит-тестам подсовывать
 * лёгкий фейковый клиент вместо настоящего `page.context().newCDPSession()`.
 */
export type ScreencastClient = Pick<
  CDPSession,
  "send" | "on" | "off" | "detach"
>;

/** Останавливает захват. Идемпотентна и безопасна при уже закрытой сессии/странице. */
export type StopScreencast = () => Promise<void>;

/** no-op стоп-функция — используется во всех ветках раннего выхода. */
const NOOP_STOP: StopScreencast = async () => {};

/** Таймаут одного POST-кадра: не даём fire-and-forget сокету зависнуть навсегда. */
const FRAME_POST_TIMEOUT_MS = 2500;

/**
 * Отправить один кадр на control-plane (fire-and-forget).
 *
 * Ошибки сети/HTTP/таймаута глотаются молча — отправка кадра никогда не
 * должна ронять или замедлять тест (тот же принцип, что и в `controlReporter`).
 * Таймаут (`AbortSignal.timeout`) нужен, чтобы «подвисший» control-plane не
 * держал открытый сокет и не задерживал завершение воркера.
 *
 * @param env Конфигурация фикстуры (URL/секрет control-plane).
 * @param frame Кадр для отправки.
 */
async function postFrame(
  env: ScreencastEnv,
  frame: FramePayload,
): Promise<void> {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (env.internalSecret !== "") {
      headers["x-internal-secret"] = env.internalSecret;
    }
    await fetch(
      `${env.controlUrl}/api/v1/qa/internal/runs/${env.runSeq}/frame`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(frame),
        signal: AbortSignal.timeout(FRAME_POST_TIMEOUT_MS),
      },
    );
  } catch {
    // Фикстура НИКОГДА не роняет тесты: сетевые ошибки и таймаут игнорируются.
  }
}

// ── Обратный канал ввода (take-control) ─────────────────────────────────────
//
// Пока идёт screencast, параллельно поллим накопленные команды ввода
// (`GET .../internal/runs/:seq/input`) и применяем их к ТОЙ ЖЕ CDP-сессии через
// домен `Input`. Ограничение (как и у screencast): только Chromium live-прогон.
// Всё fire-and-forget — ошибки глотаем, тест не роняем.

/** Интервал опроса буфера команд ввода, мс (баланс отзывчивость/нагрузка). */
const INPUT_POLL_INTERVAL_MS = 300;

/** Таймаут одного GET-поллинга команд — не держим подвисший сокет вечно. */
const INPUT_POLL_TIMEOUT_MS = 2000;

/** Кнопка мыши (зеркалит контракт control-plane, см. live/hub.ts). */
type LiveMouseButton = "left" | "right" | "middle";

/** Команда мыши (координaты нормализованы 0..1 относительно кадра). */
interface LiveMouseCmd {
  type: "mouse";
  action: "click" | "move" | "down" | "up";
  x: number;
  y: number;
  button?: LiveMouseButton;
}

/** Команда клавиатуры (печатаемый текст либо именованная клавиша). */
interface LiveKeyCmd {
  type: "key";
  key?: string;
  text?: string;
}

/** Команда прокрутки колесом (координаты нормализованы 0..1, дельты — CSS-px). */
interface LiveScrollCmd {
  type: "scroll";
  x: number;
  y: number;
  deltaY: number;
  deltaX?: number;
}

/** Любая команда обратного канала ввода. */
type LiveInputCmd = LiveMouseCmd | LiveKeyCmd | LiveScrollCmd;

/** Размеры вьюпорта кадра (CSS-px) — масштаб нормализованных координат. */
interface ViewportDims {
  width: number;
  height: number;
}

/** Битовая маска зажатых кнопок для `Input.dispatchMouseEvent.buttons`. */
function buttonMask(button: LiveMouseButton): number {
  if (button === "right") return 2;
  if (button === "middle") return 4;
  return 1;
}

/** Параметры именованной клавиши для `Input.dispatchKeyEvent`. */
interface KeyDef {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

/** Небольшой словарь распространённых спец-клавиш (code + virtual key code). */
const SPECIAL_KEYS: Record<
  string,
  { code: string; vk: number; text?: string }
> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Backspace: { code: "Backspace", vk: 8 },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  Delete: { code: "Delete", vk: 46 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
};

/**
 * Разбирает имя клавиши в параметры `Input.dispatchKeyEvent`. Для известных
 * спец-клавиш — точный `code`/`windowsVirtualKeyCode`; для прочего одиночного
 * символа — как text (обычно печать приходит через `text`, это лишь фолбэк).
 *
 * @param key Имя клавиши (DOM `KeyboardEvent.key`).
 * @returns Параметры для dispatchKeyEvent.
 */
function keyDef(key: string): KeyDef {
  const s = SPECIAL_KEYS[key];
  if (s) {
    return {
      key,
      code: s.code,
      windowsVirtualKeyCode: s.vk,
      ...(s.text !== undefined ? { text: s.text } : {}),
    };
  }
  return {
    key,
    code: "",
    windowsVirtualKeyCode: 0,
    ...(key.length === 1 ? { text: key } : {}),
  };
}

/**
 * Применяет одну команду ввода к CDP-сессии (`Input.*`). Нормализованные
 * координаты умножаются на размеры вьюпорта кадра. Ошибку одной команды
 * глотаем (страница могла закрыться/навигироваться) — не роняем ни поллинг,
 * ни тест.
 *
 * @param client CDP-сессия текущей страницы.
 * @param cmd Команда ввода.
 * @param dims Размеры вьюпорта кадра (CSS-px) для масштабирования.
 */
async function applyInputCommand(
  client: ScreencastClient,
  cmd: LiveInputCmd,
  dims: ViewportDims,
): Promise<void> {
  try {
    if (cmd.type === "mouse") {
      const x = cmd.x * dims.width;
      const y = cmd.y * dims.height;
      const button = cmd.button ?? "left";
      if (cmd.action === "move") {
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
          button: "none",
        });
      } else if (cmd.action === "down") {
        await client.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button,
          buttons: buttonMask(button),
          clickCount: 1,
        });
      } else if (cmd.action === "up") {
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button,
          buttons: 0,
          clickCount: 1,
        });
      } else {
        // click — press+release в одной точке.
        await client.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button,
          buttons: buttonMask(button),
          clickCount: 1,
        });
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button,
          buttons: 0,
          clickCount: 1,
        });
      }
    } else if (cmd.type === "scroll") {
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: cmd.x * dims.width,
        y: cmd.y * dims.height,
        deltaX: cmd.deltaX ?? 0,
        deltaY: cmd.deltaY,
      });
    } else {
      if (typeof cmd.text === "string" && cmd.text !== "") {
        await client.send("Input.insertText", { text: cmd.text });
      } else if (typeof cmd.key === "string" && cmd.key !== "") {
        const def = keyDef(cmd.key);
        await client.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          ...def,
        });
        await client.send("Input.dispatchKeyEvent", { type: "keyUp", ...def });
      }
    }
  } catch {
    // Ошибку применения одной команды глотаем — take-control не роняет тест.
  }
}

/**
 * Подключить CDP screencast к уже созданной CDP-сессии и стримить кадры.
 *
 * Вынесено из `attachScreencast` для юнит-тестируемости: не трогает `Page`,
 * принимает только узкий срез CDP-клиента и уже разобранный env.
 *
 * @param client CDP-сессия (реальная либо фейковая в тестах).
 * @param env Конфигурация фикстуры (URL/секрет control-plane).
 * @returns Функция остановки захвата (стоп + отписка + `Page.stopScreencast` +
 *   detach + остановка поллинга команд ввода take-control).
 */
export async function attachScreencastToClient(
  client: ScreencastClient,
  env: ScreencastEnv,
): Promise<StopScreencast> {
  let sentCount = 0;
  // -Infinity, а не 0: гарантирует отправку самого первого кадра независимо от
  // текущего времени (в т.ч. если часы замоканы и Date.now() стартует с 0).
  let lastSentAt = -Infinity;

  // Размеры вьюпорта для масштабирования нормализованных координат ввода.
  // Стартовый фолбэк — параметры screencast; уточняются из metadata первого же
  // кадра (deviceWidth/deviceHeight в CSS-px) до того, как пользователь успеет
  // взять управление (интерактив доступен только когда виден кадр).
  const dims: ViewportDims = {
    width: SCREENCAST_PARAMS.maxWidth,
    height: SCREENCAST_PARAMS.maxHeight,
  };

  const onFrame = (payload: {
    data: string;
    sessionId: number;
    metadata?: { deviceWidth?: number; deviceHeight?: number };
  }): void => {
    // Ack — сразу и безусловно: CDP останавливает поток, если не подтверждать кадры.
    client
      .send("Page.screencastFrameAck", { sessionId: payload.sessionId })
      .catch(() => {});

    // Уточняем реальные размеры вьюпорта из metadata кадра (для масштаба ввода).
    const md = payload.metadata;
    if (
      md !== undefined &&
      typeof md.deviceWidth === "number" &&
      md.deviceWidth > 0 &&
      typeof md.deviceHeight === "number" &&
      md.deviceHeight > 0
    ) {
      dims.width = md.deviceWidth;
      dims.height = md.deviceHeight;
    }

    const now = Date.now();
    if (now - lastSentAt < MIN_FRAME_INTERVAL_MS) return; // троттлинг: лишний кадр дропаем
    lastSentAt = now;
    sentCount += 1;
    void postFrame(env, {
      frameNo: sentCount,
      ts: now,
      dataBase64: payload.data,
    });
  };

  client.on("Page.screencastFrame", onFrame);

  try {
    await client.send("Page.startScreencast", SCREENCAST_PARAMS);
  } catch {
    // Не удалось стартовать (страница уже закрывается и т.п.) — не мешаем тесту.
    client.off("Page.screencastFrame", onFrame);
    await client.detach().catch(() => {});
    return NOOP_STOP;
  }

  // Обратный канал ввода (take-control): поллим накопленные команды и применяем
  // к этой же CDP-сессии. Стартует ТОЛЬКО после успешного screencast, чтобы
  // путь раннего выхода (startScreencast упал) не оставлял висящий таймер.
  let stopped = false;
  const pollInput = async (): Promise<void> => {
    if (stopped) return;
    try {
      const headers: Record<string, string> = {};
      if (env.internalSecret !== "") {
        headers["x-internal-secret"] = env.internalSecret;
      }
      const res = await fetch(
        `${env.controlUrl}/api/v1/qa/internal/runs/${env.runSeq}/input`,
        { headers, signal: AbortSignal.timeout(INPUT_POLL_TIMEOUT_MS) },
      );
      if (!res.ok) return;
      const body = (await res.json()) as { commands?: unknown };
      const commands = Array.isArray(body.commands)
        ? (body.commands as LiveInputCmd[])
        : [];
      for (const cmd of commands) {
        if (stopped) break;
        await applyInputCommand(client, cmd, dims);
      }
    } catch {
      // Сеть/таймаут/битый JSON — глотаем (как postFrame); повторим на след. тике.
    }
  };
  const inputTimer = setInterval(() => {
    void pollInput();
  }, INPUT_POLL_INTERVAL_MS);
  // Не держим процесс воркера живым только из-за таймера (страховка от утечки).
  (inputTimer as { unref?: () => void }).unref?.();

  return async () => {
    stopped = true;
    clearInterval(inputTimer);
    client.off("Page.screencastFrame", onFrame);
    try {
      await client.send("Page.stopScreencast");
    } catch {
      /* страница/сессия уже закрыта — игнорируем */
    }
    try {
      await client.detach();
    } catch {
      /* сессия уже отсоединена — игнорируем */
    }
  };
}

/**
 * Подключить live CDP screencast к странице теста (см. контракт вверху файла).
 *
 * No-op вне `QA_LIVE=1` и вне Chromium: возвращает stop-функцию без побочных
 * эффектов, чтобы вызывающий код (`withScreencast`) не разветвлял логику по
 * условиям.
 *
 * @param page Страница Playwright, за которой наблюдаем.
 * @param browserName Имя браузера текущего проекта (`chromium`/`firefox`/`webkit`).
 * @param env Конфигурация фикстуры (по умолчанию читается из `process.env`).
 * @returns Функция остановки захвата.
 */
export async function attachScreencast(
  page: Page,
  browserName: string,
  env: ScreencastEnv = resolveScreencastEnv(),
): Promise<StopScreencast> {
  if (!env.live || browserName !== "chromium") {
    return NOOP_STOP;
  }

  let client: CDPSession;
  try {
    client = await page.context().newCDPSession(page);
  } catch {
    // Страница/контекст уже недоступны (напр. тест уже завершается) — не критично.
    return NOOP_STOP;
  }

  return attachScreencastToClient(client, env);
}

/**
 * Обвязка для оверрайда `page` в web.ts/admin.ts/telegram.ts: цепляет live
 * screencast к уже подготовленной странице ПЕРЕД тем, как отдать её тесту
 * через `use`, и отцепляет ПОСЛЕ. No-op вне `QA_LIVE=1`/Chromium — обычный
 * прогон не платит за CDP-сессию ничего сверх самого вызова `attachScreencast`
 * (который сразу возвращает no-op stop, см. контракт вверху файла).
 *
 * @param page Страница текущего теста, уже подготовленная вызывающей фикстурой.
 * @param browserName Имя браузера текущего проекта (`chromium`/`firefox`/`webkit`).
 * @param use Функция `use` из Playwright-фикстуры `page`.
 * @param env Конфигурация фикстуры (по умолчанию читается из `process.env`).
 */
export async function withScreencast(
  page: Page,
  browserName: string,
  use: (page: Page) => Promise<void>,
  env: ScreencastEnv = resolveScreencastEnv(),
): Promise<void> {
  const stop = await attachScreencast(page, browserName, env);
  // try/finally ОБЯЗАТЕЛЕН: при падении теста (throw в use) без него stop() не
  // вызвался бы, и setInterval input-поллинга (take-control) утёк бы в
  // следующий спек того же worker'а — два поллера начали бы дренажить один seq
  // и ломать take-control. stop() идемпотентна, повторный вызов безопасен.
  try {
    await use(page);
  } finally {
    await stop();
  }
}

export { test, expect } from "@playwright/test";

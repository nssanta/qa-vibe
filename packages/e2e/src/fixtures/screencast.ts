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

/**
 * Подключить CDP screencast к уже созданной CDP-сессии и стримить кадры.
 *
 * Вынесено из `attachScreencast` для юнит-тестируемости: не трогает `Page`,
 * принимает только узкий срез CDP-клиента и уже разобранный env.
 *
 * @param client CDP-сессия (реальная либо фейковая в тестах).
 * @param env Конфигурация фикстуры (URL/секрет control-plane).
 * @returns Функция остановки захвата (стоп + отписка + `Page.stopScreencast` + detach).
 */
export async function attachScreencastToClient(
  client: ScreencastClient,
  env: ScreencastEnv,
): Promise<StopScreencast> {
  let sentCount = 0;
  // -Infinity, а не 0: гарантирует отправку самого первого кадра независимо от
  // текущего времени (в т.ч. если часы замоканы и Date.now() стартует с 0).
  let lastSentAt = -Infinity;

  const onFrame = (payload: { data: string; sessionId: number }): void => {
    // Ack — сразу и безусловно: CDP останавливает поток, если не подтверждать кадры.
    client
      .send("Page.screencastFrameAck", { sessionId: payload.sessionId })
      .catch(() => {});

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

  return async () => {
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
  await use(page);
  await stop();
}

export { test, expect } from "@playwright/test";

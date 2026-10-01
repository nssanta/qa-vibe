/**
 * Захват авторизованной сессии — два режима.
 *
 * Особенности фронта maracuya_web, которые определяют способ логина:
 *  1. Session-cookie — httpOnly и живёт на ОТДЕЛЬНОМ API-домене (api.maracuya.dev),
 *     а SPA — на chat.maracuya.dev. Playwright НЕ отправляет подсунутую в
 *     storageState httpOnly-куку в кросс-доменный browser-`fetch`, поэтому просто
 *     положить куку в storageState недостаточно — приложение видит гостя.
 *     Решение: логинимся НАТИВНО изнутри страницы (`fetch` с credentials), тогда
 *     Set-Cookie оседает в cookie jar браузера как настоящая — и bootstrap её шлёт.
 *  2. При первой загрузке (пустой `appVersion`) приложение делает форс-reload
 *     (`?_v=…`, см. useCacheRefresh.ts) и сбрасывает состояние. Предустанавливаем
 *     `appVersion` = текущей версии из /meta.json, чтобы reload не срабатывал.
 *
 * Режимы:
 *  1. Пароль (по умолчанию) — нативный вход `POST /users/login` изнутри
 *     страницы, без участия человека (см. п.1 выше). Аккаунт должен иметь
 *     пароль; passwordless-код не нужен.
 *  2. Ручной (`E2E_CAPTURE_HEADED=1`) — открывает ГОЛОВНОЙ (не headless)
 *     браузер на /chat и ждёт, пока человек залогинится САМ в открывшемся
 *     окне — нужен, например, для входа через соцпровайдера (Яндекс и т.п.),
 *     который программно паролем не пройти. Опрашивает роль в сторе, пока
 *     она не перестанет быть guest, до большого таймаута; печатает
 *     инструкцию в консоль. Окно закрывается автоматически сразу после
 *     сохранения storageState.
 *
 * Результат в обоих режимах — полный storageState (нативная кука +
 * zustand-стор) в файл (по умолчанию `.auth/user.json`).
 *
 * Параметры (env):
 *  - E2E_CAPTURE_EMAIL / E2E_CAPTURE_PASSWORD — учётка для захвата; фолбэк —
 *    E2E_USER_EMAIL / E2E_USER_PASSWORD (те же переменные, что использует
 *    остальной e2e). В ручном режиме пароль не обязателен — человек вводит
 *    его сам в форме входа.
 *  - E2E_CAPTURE_OUT — путь для сохранённого storageState; фолбэк —
 *    `storageState.user` (обычный путь, который использует проект web-auth).
 *    Так можно захватывать сессию ДРУГОГО аккаунта в отдельный файл для
 *    мульти-аккаунт сценариев (см. `QA_AUTH_STORAGE_STATE` в
 *    `playwright.config.ts`), не перезаписывая основной `.auth/user.json`.
 *  - E2E_CAPTURE_HEADED=1 — ручной режим (см. выше). По умолчанию — прежний
 *    парольный флоу без изменений.
 *
 * Запуск: `QA_ENV=dev npm run auth:capture --workspace @qa/e2e`
 * (нужны E2E_USER_EMAIL и E2E_USER_PASSWORD в .env, либо E2E_CAPTURE_EMAIL/
 * E2E_CAPTURE_PASSWORD для другого аккаунта).
 */
import { chromium, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { urls, auth, storageState, profile } from "../config";
import { browserLaunchOptions } from "../browserLaunch";

/** Таймаут ожидания ручного входа (`E2E_CAPTURE_HEADED=1`). */
const MANUAL_LOGIN_TIMEOUT_MS = 5 * 60_000;
/** Интервал опроса роли в сторе во время ожидания ручного входа. */
const MANUAL_LOGIN_POLL_MS = 2_000;

/** Читает роль пользователя из zustand-стора в localStorage (persist name `userStore`). */
async function readStoreRole(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem("userStore") ?? "{}")?.state?.user
        ?.role as string | undefined;
    } catch {
      return undefined;
    }
  });
}

/** Параметры нативного парольного захвата сессии (см. `passwordLoginCapture`). */
export interface PasswordCaptureOptions {
  /** Базовый URL SPA (chat.*), для appVersion и baseURL контекста. */
  webUrl: string;
  /** Базовый URL API-шлюза (уже с префиксом /gateway/api/v1), для нативного fetch-логина. */
  apiUrl: string;
  email: string;
  password: string;
  /** Путь, куда сохранить полный storageState (куки + localStorage). */
  outPath: string;
}

/** Результат успешного захвата — роль пользователя из zustand-стора после логина. */
export interface PasswordCaptureResult {
  role: string;
}

/**
 * Нативный парольный вход изнутри headless-страницы + сохранение полного
 * storageState. Общее ядро для CLI `auth:capture` (см. `main()` ниже) и
 * tier-сессий в `global-setup.ts` — оба нуждаются в ТОЧНО ТАКОМ же обходе
 * кросс-доменного httpOnly-cookie ограничения (см. докстринг модуля, п.1):
 * простая инъекция cookie в storageState недостаточна, нужен реальный
 * `fetch(..., { credentials: "include" })` изнутри страницы, чтобы Set-Cookie
 * осел в cookie jar браузера как настоящий.
 *
 * @param opts - параметры захвата (см. `PasswordCaptureOptions`).
 * @returns Роль пользователя после успешного входа.
 * @throws Error, если логин не удался или приложение не подхватило сессию.
 */
export async function passwordLoginCapture(
  opts: PasswordCaptureOptions,
): Promise<PasswordCaptureResult> {
  const metaRes = await fetch(`${opts.webUrl}/meta.json?_t=${Date.now()}`);
  const appVersion = String(
    ((await metaRes.json()) as { version?: unknown }).version ?? "",
  );

  const browser = await chromium.launch({
    ...browserLaunchOptions(),
    headless: true,
  });
  try {
    const context = await browser.newContext({
      baseURL: opts.webUrl,
      locale: "ru-RU",
    });
    const page = await context.newPage();
    await page.addInitScript((v) => {
      localStorage.setItem("appVersion", v);
      localStorage.setItem("cookieConsentAccepted", "true");
    }, appVersion);
    await page.goto("/chat", { waitUntil: "domcontentloaded" });

    const result = await page.evaluate(
      async ({ api, email, password }) => {
        const r = await fetch(`${api}/users/login`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const body = (await r.json().catch(() => ({}))) as {
          user?: { role?: string };
        };
        return { status: r.status, role: body.user?.role };
      },
      { api: opts.apiUrl, email: opts.email, password: opts.password },
    );

    if (result.status !== 200 || result.role === "guest" || !result.role) {
      throw new Error(
        `Вход по паролю не удался: status=${result.status}, role=${result.role}`,
      );
    }

    // Перезагружаем чат — приложение поднимает сессию по настоящей куке.
    await page.goto("/chat", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const role = await readStoreRole(page);
    if (role === "guest" || role === undefined) {
      throw new Error(
        `Приложение не подхватило сессию (роль в сторе: ${role}).`,
      );
    }

    await context.storageState({ path: opts.outPath });
    return { role };
  } finally {
    await browser.close();
  }
}

/** Email аккаунта для захвата: E2E_CAPTURE_EMAIL, иначе E2E_USER_EMAIL (`auth.userEmail`). */
function resolveEmail(): string {
  return (process.env.E2E_CAPTURE_EMAIL ?? "").trim() || auth.userEmail;
}

/** Пароль аккаунта для захвата: E2E_CAPTURE_PASSWORD, иначе E2E_USER_PASSWORD. */
function resolvePassword(): string {
  return (
    (process.env.E2E_CAPTURE_PASSWORD ?? "").trim() ||
    (process.env.E2E_USER_PASSWORD ?? "").trim()
  );
}

/** Путь сохранения storageState: E2E_CAPTURE_OUT, иначе обычный `storageState.user`. */
function resolveOutPath(): string {
  return (process.env.E2E_CAPTURE_OUT ?? "").trim() || storageState.user;
}

/** Ручной режим (`E2E_CAPTURE_HEADED=1`) — headed-браузер, вход руками. */
function isHeaded(): boolean {
  return (process.env.E2E_CAPTURE_HEADED ?? "").trim() === "1";
}

/**
 * Ждёт, пока человек залогинится вручную в открывшемся окне (опрос роли в
 * сторе до большого таймаута). Печатает инструкцию сразу при входе в режим.
 *
 * @param page Страница headed-браузера, открытая на /chat.
 * @returns Роль пользователя после успешного входа.
 * @throws Error, если за `MANUAL_LOGIN_TIMEOUT_MS` роль так и осталась guest/undefined.
 */
async function waitForManualLogin(page: Page): Promise<string> {
  // eslint-disable-next-line no-console
  console.log(
    "\n[auth:capture] Ручной режим (E2E_CAPTURE_HEADED=1): войдите вручную в " +
      "открывшемся окне браузера — окно закроется автоматически после сохранения " +
      `сессии (ждём до ${MANUAL_LOGIN_TIMEOUT_MS / 1000}s)…\n`,
  );
  const deadline = Date.now() + MANUAL_LOGIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const role = await readStoreRole(page);
    if (role && role !== "guest") return role;
    await page.waitForTimeout(MANUAL_LOGIN_POLL_MS);
  }
  throw new Error(
    `Не дождались ручного входа за ${MANUAL_LOGIN_TIMEOUT_MS / 1000}s (роль в сторе всё ещё guest/не определена).`,
  );
}

async function main(): Promise<void> {
  const email = resolveEmail();
  const outPath = resolveOutPath();
  const headed = isHeaded();

  let storeRole: string;

  if (headed) {
    // Ручной режим держит браузер/страницу открытыми весь вход человека —
    // не выражается через `passwordLoginCapture` (тот делает headless
    // одношаговый парольный вход), поэтому остаётся инлайн.
    const metaRes = await fetch(`${urls.web}/meta.json?_t=${Date.now()}`);
    const appVersion = String(
      ((await metaRes.json()) as { version?: unknown }).version ?? "",
    );
    const browser = await chromium.launch({
      ...browserLaunchOptions(),
      headless: false,
    });
    const context = await browser.newContext({
      baseURL: urls.web,
      locale: "ru-RU",
    });
    const page = await context.newPage();
    await page.addInitScript((v) => {
      localStorage.setItem("appVersion", v);
      localStorage.setItem("cookieConsentAccepted", "true");
    }, appVersion);
    await page.goto("/chat", { waitUntil: "domcontentloaded" });

    storeRole = await waitForManualLogin(page);
    await context.storageState({ path: outPath });
    await browser.close();
  } else {
    const password = resolvePassword();
    if (!password) {
      throw new Error(
        "E2E_CAPTURE_PASSWORD/E2E_USER_PASSWORD не задан. Укажи пароль QA-аккаунта в " +
          "packages/e2e/.env, либо запусти в ручном режиме (E2E_CAPTURE_HEADED=1).",
      );
    }
    try {
      const result = await passwordLoginCapture({
        webUrl: urls.web,
        apiUrl: urls.api,
        email,
        password,
        outPath,
      });
      storeRole = result.role;
    } catch (err) {
      throw new Error(
        `${(err as Error).message}. Проверь E2E_CAPTURE_EMAIL/E2E_CAPTURE_PASSWORD ` +
          "(или E2E_USER_EMAIL/E2E_USER_PASSWORD).",
      );
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    `\n[auth:capture] Сессия сохранена → ${outPath}\n  role=${storeRole}, email=${email}\n`,
  );

  // Мостик в vault: если задан control-plane — кладём захваченную сессию в
  // зашифрованное хранилище, чтобы раннер переиспользовал её (getSession по
  // env+role) без ручного копирования файла. Ошибка не критична — локальный
  // файл уже сохранён выше.
  await uploadSessionToVault(outPath, email).catch((err) => {
    // eslint-disable-next-line no-console
    console.warn(
      `[auth:capture] не удалось положить сессию в vault (файл сохранён локально): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  });
}

/**
 * Кладёт захваченную сессию в vault control-plane (POST /vault/sessions), чтобы
 * раннер переиспользовал её (getSession по env+role) без ручного копирования
 * файла. Тихо пропускается, если control-plane не сконфигурирован
 * (QA_CONTROL_URL пуст) — локальный файл storageState в любом случае сохранён.
 *
 * Роль берётся из E2E_CAPTURE_ROLE (admin|user, по умолчанию user), окружение —
 * из активного профиля QA_ENV (по умолчанию local).
 *
 * @param outPath Путь к сохранённому storageState.
 * @param email   Email аккаунта (метаданные сессии).
 */
async function uploadSessionToVault(
  outPath: string,
  email: string,
): Promise<void> {
  const controlUrl = (process.env.QA_CONTROL_URL ?? "").trim();
  if (!controlUrl) return;
  const secret = (process.env.QA_INTERNAL_SECRET ?? "").trim();
  const env = profile.name;
  const role =
    (process.env.E2E_CAPTURE_ROLE ?? "").trim() === "admin" ? "admin" : "user";
  const storageStateJson = await readFile(outPath, "utf8");
  const res = await fetch(`${controlUrl}/api/v1/qa/vault/sessions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(secret ? { "X-Internal-Secret": secret } : {}),
    },
    body: JSON.stringify({ env, role, email, storageState: storageStateJson }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // eslint-disable-next-line no-console
  console.log(
    `[auth:capture] сессия также сохранена в vault (env=${env}, role=${role})`,
  );
}

// This module is also imported by global-setup for passwordLoginCapture.
// Importing it must never perform a login, launch a browser, or exit the runner.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}

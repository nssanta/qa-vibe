/**
 * Захват авторизованной сессии — вход по паролю в браузере (без OTP-кодов).
 *
 * Особенности фронта maracuya_web, которые определяют этот способ:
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
 * Вход — по паролю (`POST /users/login`). Аккаунт должен иметь пароль
 * (`E2E_USER_PASSWORD`); passwordless-код не нужен. Результат — полный
 * storageState (нативная кука + zustand-стор) в `.auth/user.json`.
 *
 * Запуск: `QA_ENV=dev npm run auth:capture --workspace @qa/e2e`
 * (нужны E2E_USER_EMAIL и E2E_USER_PASSWORD в .env).
 */
import { chromium, type Page } from "@playwright/test";
import { urls, auth, storageState } from "../config";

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

async function main(): Promise<void> {
  const password = (process.env.E2E_USER_PASSWORD ?? "").trim();
  if (!password) {
    throw new Error(
      "E2E_USER_PASSWORD не задан. Укажи пароль QA-аккаунта в packages/e2e/.env.",
    );
  }

  // Текущая версия приложения — чтобы отключить форс-reload первой загрузки.
  const metaRes = await fetch(`${urls.web}/meta.json?_t=${Date.now()}`);
  const appVersion = String(
    ((await metaRes.json()) as { version?: unknown }).version ?? "",
  );

  const browser = await chromium.launch({ headless: true });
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

  // Нативный вход по паролю изнутри страницы — Set-Cookie ляжет в jar браузера.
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
    { api: urls.api, email: auth.userEmail, password },
  );

  if (result.status !== 200 || result.role === "guest" || !result.role) {
    await browser.close();
    throw new Error(
      `Вход по паролю не удался: status=${result.status}, role=${result.role}. Проверь E2E_USER_EMAIL/E2E_USER_PASSWORD.`,
    );
  }

  // Перезагружаем чат — приложение поднимает сессию по настоящей куке.
  await page.goto("/chat", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  const storeRole = await readStoreRole(page);
  if (storeRole === "guest" || storeRole === undefined) {
    await browser.close();
    throw new Error(
      `Приложение не подхватило сессию (роль в сторе: ${storeRole}).`,
    );
  }

  await context.storageState({ path: storageState.user });
  await browser.close();
  // eslint-disable-next-line no-console
  console.log(
    `\n[auth:capture] Сессия сохранена → ${storageState.user}\n  role=${storeRole}, email=${auth.userEmail}\n`,
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

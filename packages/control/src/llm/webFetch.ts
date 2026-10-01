/**
 * Клиент web-search-engine — «зрение» ИИ-агента сборки автотест-сценариев:
 * получает markdown-версию произвольной страницы по URL, чтобы модель видела
 * реальный DOM/текст перед тем, как предлагать селекторы, а не выдумывала их.
 *
 * Интерфейс намеренно узкий (как `LlmClient` в client.ts) — чтобы юнит-тесты
 * agentLoop подменяли его fake-ом без сети.
 */

import { isIP } from "node:net";
import type { WebFetchConfig } from "../config.js";

/** Результат обращения к web-search-engine за содержимым страницы. */
export interface WebFetchResult {
  /** Markdown-версия страницы (обрезано до ~8000 символов — бюджет промпта). */
  markdown?: string;
  /** Текстовая версия (если сервис вернул её вместо/вместе с markdown). */
  text?: string;
  /** Текст ошибки (сеть/HTTP/таймаут) — при ошибке markdown/text отсутствуют. */
  error?: string;
}

/**
 * Узкий интерфейс клиента «зрения» (для подмены fake-ом в тестах).
 *
 * `fetchPage` НЕ бросает исключений на сетевых/HTTP-ошибках (они возвращаются
 * как `{error}`) — ИСКЛЮЧЕНИЕ: SSRF-гвард (см. {@link assertSafeUrl}, код-ревью
 * FIX7) бросает Error ДО пересылки запроса, если URL запрещён (приватная
 * сеть/loopback/метаданные облака) или использует недопустимую схему. Это
 * ловит вызывающий `agentLoop.executeTool` (общий try/catch вокруг вызова
 * тула) и отдаёт модели как текст ошибки инструмента — не 500.
 */
export interface WebFetchClient {
  /** Возвращает markdown/text страницы или текст ошибки; см. докстринг интерфейса про SSRF-гвард. */
  fetchPage(url: string): Promise<WebFetchResult>;
  /** true, если web-search-engine сконфигурирован (иначе тул недоступен). */
  isConfigured(): boolean;
}

/**
 * Хосты, которые считаем локальными/метаданными облака (без резолва DNS —
 * только буквальное имя хоста; резолв добавил бы задержку/сетевую
 * зависимость и не покрывает случай, когда снаружи скормили уже IP).
 */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
]);

/**
 * IPv4-адрес указывает на приватную/служебную/loopback-сеть (SSRF-гвард, см.
 * код-ревью FIX7): `127.0.0.0/8` и явный `0.0.0.0` (loopback/unspecified),
 * `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (частные сети RFC 1918),
 * `169.254.0.0/16` (link-local — сюда же попадают метаданные облака,
 * `169.254.169.254`).
 *
 * @param ip IPv4-адрес (уже проверен `net.isIP` === 4).
 */
function isBlockedIPv4(ip: string): boolean {
  const octets = ip.split(".").map(Number);
  const [a, b] = octets as [number, number, number, number];
  if (a === 127) return true;
  if (a === 0 && b === 0) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * IPv6-адрес указывает на loopback/link-local/ULA-сеть (SSRF-гвард): `::1`
 * (loopback), `fc00::/7` (Unique Local Address — приватные сети), `fe80::/10`
 * (link-local, тот же смысл, что и IPv4 169.254.0.0/16).
 *
 * @param ip IPv6-адрес (уже проверен `net.isIP` === 6).
 */
function isBlockedIPv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm === "::1") return true;
  if (norm.startsWith("fc") || norm.startsWith("fd")) return true;
  if (norm.startsWith("fe80")) return true;
  return false;
}

/**
 * SSRF-гвард (код-ревью FIX7): проверяет URL ПЕРЕД пересылкой в
 * web-search-engine — разрешены только схемы `http`/`https`, запрещены
 * localhost/приватные/loopback/link-local хосты и адреса метаданных облака.
 * web-search-engine — внутренний сервис, способный ходить в приватную сеть
 * платформы; без этой проверки `web_fetch` был бы поверхностью SSRF (агент
 * мог бы попросить его дёрнуть внутренний адрес).
 *
 * @param rawUrl Сырой URL из аргумента tool-вызова агента.
 * @throws Error с понятным текстом, если URL невалиден или запрещён.
 */
function assertSafeUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`web_fetch: невалидный URL "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `web_fetch: недопустимая схема "${parsed.protocol}" — разрешены только http/https`,
    );
  }
  // URL.hostname для IPv6 отдаёт хост в квадратных скобках ("[::1]") — снимаем
  // их перед проверкой имени/IP.
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new Error(
      `web_fetch: хост "${hostname}" запрещён (локальный адрес/метаданные облака)`,
    );
  }
  const ipVersion = isIP(hostname);
  const blocked =
    (ipVersion === 4 && isBlockedIPv4(hostname)) ||
    (ipVersion === 6 && isBlockedIPv6(hostname));
  if (blocked) {
    throw new Error(
      `web_fetch: адрес "${hostname}" запрещён (приватная/служебная сеть)`,
    );
  }
}

/** Максимальная длина markdown/text в результате (бюджет промпта LLM). */
const MAX_CONTENT_LENGTH = 8000;

/** Таймаут одной попытки запроса, мс. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Число ДОПОЛНИТЕЛЬНЫХ попыток при сетевой ошибке/таймауте (не при HTTP-ошибке). */
const NETWORK_RETRIES = 1;

/** Пауза между сетевыми ретраями, мс. */
const RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * HTTP-реализация клиента поверх internal API web-search-engine
 * (`POST {baseUrl}/api/v1/web/fetch`).
 */
export class HttpWebFetchClient implements WebFetchClient {
  /**
   * @param cfg       Конфигурация (baseUrl/token).
   * @param fetchImpl Реализация fetch (для тестов — стаб; по умолчанию — глобальный fetch).
   */
  constructor(
    private readonly cfg: WebFetchConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** true, если QA_WEB_FETCH_URL задан (иначе тул `web_fetch` недоступен). */
  isConfigured(): boolean {
    return this.cfg.baseUrl !== "";
  }

  async fetchPage(url: string): Promise<WebFetchResult> {
    if (!this.isConfigured()) {
      return {
        error:
          "web_fetch недоступен: QA_WEB_FETCH_URL не сконфигурирован на этом стенде",
      };
    }
    // SSRF-гвард ДО пересылки в web-search-engine (см. код-ревью FIX7) — бросает
    // Error (не возвращает {error}), см. докстринг WebFetchClient/assertSafeUrl.
    assertSafeUrl(url);
    const endpoint = `${this.cfg.baseUrl.replace(/\/+$/, "")}/api/v1/web/fetch`;
    let lastError = "";
    for (let attempt = 0; attempt <= NETWORK_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.cfg.token ? { "x-service-token": this.cfg.token } : {}),
          },
          body: JSON.stringify({
            url,
            format: "markdown",
            render_mode: "auto",
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          const body = (await res.text()).slice(0, 500);
          // HTTP-ошибка — НЕ ретраим (ретраим только сеть/таймаут, см. докстринг).
          return { error: `web_fetch HTTP ${res.status}: ${body}` };
        }
        const data = (await res.json()) as {
          markdown?: string;
          text?: string;
        };
        return {
          ...(typeof data.markdown === "string"
            ? { markdown: data.markdown.slice(0, MAX_CONTENT_LENGTH) }
            : {}),
          ...(typeof data.text === "string"
            ? { text: data.text.slice(0, MAX_CONTENT_LENGTH) }
            : {}),
        };
      } catch (err) {
        clearTimeout(timer);
        const isAbort = (err as Error).name === "AbortError";
        lastError = isAbort
          ? `web_fetch таймаут (${REQUEST_TIMEOUT_MS}мс)`
          : `web_fetch сетевая ошибка: ${(err as Error).message}`;
        if (attempt < NETWORK_RETRIES) {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
      }
    }
    return { error: lastError };
  }
}

/**
 * Заглушка «не сконфигурирован» — используется вместо `HttpWebFetchClient`,
 * когда `QA_WEB_FETCH_URL` пуст (или роутер собран без webFetch вовсе), чтобы
 * агентному циклу не приходилось разбирать `undefined` отдельно от «клиент
 * есть, но недоступен».
 */
export const UNCONFIGURED_WEB_FETCH: WebFetchClient = {
  isConfigured: () => false,
  fetchPage: async () => ({
    error:
      "web_fetch недоступен: QA_WEB_FETCH_URL не сконфигурирован на этом стенде",
  }),
};

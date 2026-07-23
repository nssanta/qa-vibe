/**
 * Клиент web-search-engine — «зрение» ИИ-агента сборки автотест-сценариев:
 * получает markdown-версию произвольной страницы по URL, чтобы модель видела
 * реальный DOM/текст перед тем, как предлагать селекторы, а не выдумывала их.
 *
 * Интерфейс намеренно узкий (как `LlmClient` в client.ts) — чтобы юнит-тесты
 * agentLoop подменяли его fake-ом без сети.
 */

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

/** Узкий интерфейс клиента «зрения» (для подмены fake-ом в тестах). */
export interface WebFetchClient {
  /** Возвращает markdown/text страницы или текст ошибки. Не бросает исключений. */
  fetchPage(url: string): Promise<WebFetchResult>;
  /** true, если web-search-engine сконфигурирован (иначе тул недоступен). */
  isConfigured(): boolean;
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
    error: "web_fetch недоступен: QA_WEB_FETCH_URL не сконфигурирован на этом стенде",
  }),
};

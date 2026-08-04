/**
 * LLM-клиент для QA-фич (черновик сценария, диагноз падений).
 *
 * Интерфейс намеренно узкий (`complete`) — чтобы юнит-тесты подменяли его fake-ом
 * без сети. Реальная реализация ходит в OpenAI-совместимый vLLM
 * (`/chat/completions`, см. packages/e2e/.env: plus1/pro1.maracuya.ru).
 */

import type { LlmConfig } from "../config.js";

/** Роль сообщения истории. Доверенная системная инструкция хранится отдельно. */
export type LlmRole = "user" | "assistant";

/** Одно сообщение диалога. */
export interface LlmMessage {
  role: LlmRole;
  content: string;
}

/** Параметры одного вызова LLM. */
export interface LlmCompleteOpts {
  /** Доверенная серверная инструкция модели (AI SDK 7: top-level instructions). */
  instructions?: string;
  messages: LlmMessage[];
  /** Температура сэмплирования (для строгого JSON — 0). */
  temperature?: number;
  /** Использовать «pro»-модель, если сконфигурирована. */
  pro?: boolean;
  /** Таймаут запроса, мс (по умолчанию 60_000). */
  timeoutMs?: number;
  /** Optional caller cancellation (AI-agent pause/stop). */
  abortSignal?: AbortSignal;
}

/** Узкий интерфейс LLM-клиента (для подмены в тестах). */
export interface LlmClient {
  /** Возвращает текст ответа модели. Бросает при сетевой/HTTP-ошибке. */
  complete(opts: LlmCompleteOpts): Promise<string>;
  /** Имя используемой модели (для метаданных диагноза/кэша). */
  modelName(pro?: boolean): string;
}

/** Ошибка обращения к LLM (сеть/HTTP/таймаут). */
export class LlmError extends Error {}

/**
 * HTTP-реализация LLM-клиента поверх OpenAI-совместимого `/chat/completions`.
 */
export class HttpLlmClient implements LlmClient {
  constructor(private readonly cfg: LlmConfig) {}

  /** true, если базовая модель сконфигурирована (иначе LLM-фичи выключены). */
  static isConfigured(cfg: LlmConfig): boolean {
    return cfg.baseUrl !== "" && cfg.model !== "";
  }

  modelName(pro = false): string {
    if (pro && this.cfg.proModel !== "") return this.cfg.proModel;
    return this.cfg.model;
  }

  /** Выбирает базовый URL/ключ/модель (pro при наличии, иначе дефолт). */
  private endpoint(pro: boolean): {
    baseUrl: string;
    apiKey: string;
    model: string;
  } {
    if (pro && this.cfg.proBaseUrl !== "" && this.cfg.proModel !== "") {
      return {
        baseUrl: this.cfg.proBaseUrl,
        apiKey: this.cfg.proApiKey,
        model: this.cfg.proModel,
      };
    }
    return {
      baseUrl: this.cfg.baseUrl,
      apiKey: this.cfg.apiKey,
      model: this.cfg.model,
    };
  }

  async complete(opts: LlmCompleteOpts): Promise<string> {
    const { baseUrl, apiKey, model } = this.endpoint(opts.pro ?? false);
    const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (opts.abortSignal?.aborted) controller.abort();
    opts.abortSignal?.addEventListener("abort", abortFromCaller, {
      once: true,
    });
    const timer = setTimeout(
      () => controller.abort(),
      opts.timeoutMs ?? 60_000,
    );
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [
            ...(opts.instructions
              ? [{ role: "system", content: opts.instructions }]
              : []),
            ...opts.messages,
          ],
          temperature: opts.temperature ?? 0,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 500);
        throw new LlmError(`LLM HTTP ${res.status}: ${body}`);
      }
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim() === "") {
        throw new LlmError("LLM вернул пустой ответ");
      }
      return content;
    } catch (err) {
      if (err instanceof LlmError) throw err;
      if ((err as Error).name === "AbortError") {
        throw new LlmError(`LLM таймаут (${opts.timeoutMs ?? 60_000}мс)`);
      }
      throw new LlmError(`LLM запрос не удался: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
      opts.abortSignal?.removeEventListener("abort", abortFromCaller);
    }
  }
}

/** Маршрутизатор LLM: политика проекта → политика платформы → legacy env. */

import type { LlmConfig } from "../config.js";
import type { LlmFeature, LlmTier } from "../store/types.js";
import {
  HttpLlmClient,
  LlmError,
  type LlmClient,
  type LlmCompleteOpts,
} from "./client.js";
import { log } from "../log.js";
import {
  completeProvider,
  LlmRequestError,
  LlmRouteUnavailableError,
  LlmSettingsStore,
  LlmUpstreamError,
} from "./settings.js";

const MAX_ROUTE_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 15_000;
const MAX_REQUEST_RETRY_BUDGET_MS = 60_000;

function statusOf(error: unknown): number | undefined {
  if (error instanceof LlmUpstreamError) return error.status;
  const matched = String(error).match(/HTTP\s+(\d{3})/i);
  return matched ? Number(matched[1]) : undefined;
}

export function canFallback(error: unknown): boolean {
  if (error instanceof LlmRequestError) return false;
  const status = statusOf(error);
  // 400 означает ошибку самого запроса: повторять его у другого провайдера
  // опасно и обычно бессмысленно. Остальные provider/config ошибки могут быть
  // исправлены только следующим ЯВНО заданным route.
  return status !== 400 && !/невалидный запрос/i.test(String(error));
}

export function shouldRetrySameRoute(error: unknown): boolean {
  if (
    error instanceof LlmRouteUnavailableError ||
    error instanceof LlmRequestError
  )
    return false;
  if (error instanceof LlmUpstreamError && error.retryable !== undefined) {
    return error.retryable;
  }
  const status = statusOf(error);
  // 402 — нет баланса: не ждём, но следующий ЯВНО разрешённый fallback допустим.
  if (
    status === 402 ||
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404
  )
    return false;
  return (
    status === undefined ||
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  );
}

function retryDelay(error: unknown, retryIndex: number): number {
  const hinted =
    error instanceof LlmUpstreamError ? error.retryAfterMs : undefined;
  if (hinted !== undefined) return Math.min(hinted, MAX_RETRY_DELAY_MS);
  // 750ms, 1500ms + небольшой jitter, чтобы несколько воркеров не били синхронно.
  return Math.min(
    750 * 2 ** retryIndex + Math.floor(Math.random() * 250),
    MAX_RETRY_DELAY_MS,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FeatureClient implements LlmClient {
  private lastModel = "";

  constructor(
    private readonly settings: LlmSettingsStore,
    private readonly legacy: LlmConfig,
    private readonly feature: Exclude<LlmFeature, "default">,
    private readonly deps: RoutedClientDeps,
  ) {}

  modelName(): string {
    return this.lastModel || this.legacy.model || "не настроена";
  }

  async complete(opts: LlmCompleteOpts): Promise<string> {
    const deadline = this.deps.now() + MAX_REQUEST_RETRY_BUDGET_MS;
    const tier: LlmTier = opts.pro ? "advanced" : "standard";
    const routes = await this.settings.resolve(this.feature, tier);
    if (!routes) {
      if (!this.legacy.baseUrl || !this.legacy.model) {
        throw new LlmError(
          "LLM не настроен: добавь подключение и маршрут в Настройках LLM",
        );
      }
      const client = new HttpLlmClient(this.legacy);
      const text = await client.complete(opts);
      this.lastModel = client.modelName(opts.pro);
      return text;
    }
    let lastError: unknown;
    const unavailableConnections = new Set<string>();
    for (const route of routes) {
      if (unavailableConnections.has(route.connectionId)) continue;
      for (let attempt = 0; attempt < MAX_ROUTE_ATTEMPTS; attempt++) {
        try {
          if (opts.abortSignal?.aborted) {
            throw new LlmError("LLM-запрос отменён пользователем");
          }
          const { connection, secret } =
            await this.settings.connectionWithSecret(route.connectionId);
          const result = await this.deps.complete(
            connection,
            secret,
            route.modelId,
            {
              ...(opts.instructions ? { instructions: opts.instructions } : {}),
              messages: opts.messages,
              temperature: opts.temperature ?? 0,
              timeoutMs: Math.min(
                opts.timeoutMs ?? MAX_REQUEST_RETRY_BUDGET_MS,
                Math.max(1, deadline - this.deps.now()),
              ),
              ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
            },
          );
          this.lastModel = `${connection.providerId}/${
            result.resolvedModelId ?? route.modelId
          }`;
          return result.text;
        } catch (error) {
          if (opts.abortSignal?.aborted) {
            throw new LlmError("LLM-запрос отменён пользователем");
          }
          lastError = error;
          const willRetry =
            attempt + 1 < MAX_ROUTE_ATTEMPTS && shouldRetrySameRoute(error);
          if (!willRetry) break;
          const delayMs = Math.min(
            retryDelay(error, attempt),
            Math.max(0, deadline - this.deps.now()),
          );
          if (delayMs <= 0) {
            log.warn("llm retry budget exhausted", {
              feature: this.feature,
              model: route.modelId,
            });
            break;
          }
          log.warn("llm route retry", {
            feature: this.feature,
            model: route.modelId,
            attempt: attempt + 1,
            delayMs,
            status: statusOf(error),
          });
          await this.deps.sleep(delayMs);
        }
      }
      log.warn("llm route exhausted; trying explicit fallback", {
        feature: this.feature,
        model: route.modelId,
        status: statusOf(lastError),
      });
      if (!canFallback(lastError)) throw lastError;
      const status = statusOf(lastError);
      if (
        lastError instanceof LlmRouteUnavailableError ||
        status === 401 ||
        status === 402 ||
        status === 403
      ) {
        unavailableConnections.add(route.connectionId);
      }
      if (this.deps.now() >= deadline) break;
    }
    throw lastError instanceof Error
      ? lastError
      : new LlmError("Все LLM fallback-маршруты недоступны");
  }
}

export interface RoutedClientDeps {
  complete: typeof completeProvider;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const DEFAULT_DEPS: RoutedClientDeps = {
  complete: completeProvider,
  sleep,
  now: Date.now,
};

/** LlmClient с дополнительным bind к конкретной функции control-plane. */
export class RoutedLlmClient implements LlmClient {
  private readonly clients = new Map<string, FeatureClient>();

  constructor(
    private readonly settings: LlmSettingsStore,
    private readonly legacy: LlmConfig,
    private readonly deps: RoutedClientDeps = DEFAULT_DEPS,
  ) {}

  forFeature(feature: Exclude<LlmFeature, "default">): LlmClient {
    let client = this.clients.get(feature);
    if (!client) {
      client = new FeatureClient(
        this.settings,
        this.legacy,
        feature,
        this.deps,
      );
      this.clients.set(feature, client);
    }
    return client;
  }

  modelName(pro?: boolean): string {
    return this.forFeature("draft").modelName(pro);
  }

  complete(opts: LlmCompleteOpts): Promise<string> {
    return this.forFeature("draft").complete(opts);
  }
}

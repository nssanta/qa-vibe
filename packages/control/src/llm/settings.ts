/**
 * Хранилище и transport для настраиваемых LLM-подключений.
 * Секреты остаются только на control-plane: UI получает исключительно маску.
 */

import { ObjectId } from "mongodb";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  APICallError,
  InvalidPromptError,
  generateText,
  type LanguageModel,
} from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { Store } from "../store/mongo.js";
import type {
  LlmConnectionDoc,
  LlmFeature,
  LlmModelSnapshotDoc,
  LlmPolicyDoc,
  LlmRouteRef,
  LlmScope,
  LlmTier,
} from "../store/types.js";
import {
  decrypt,
  encrypt,
  isKeyConfigured,
  maskSecret,
} from "../vault/crypto.js";
import { getActiveProjectId } from "../store/projects.js";
import { LlmError } from "./client.js";

/** Ошибка upstream с машинно-читаемым HTTP-статусом и паузой из Retry-After. */
export class LlmUpstreamError extends LlmError {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryAfterMs?: number,
    public readonly retryable?: boolean,
  ) {
    super(message);
  }
}

/** Локально невалидный запрос: повтор и fallback не изменят результат. */
export class LlmRequestError extends LlmError {}

export class LlmSettingsError extends LlmError {
  constructor(
    message: string,
    public readonly code:
      | "VALIDATION"
      | "NOT_FOUND"
      | "CONFLICT"
      | "VAULT_UNCONFIGURED"
      | "CUSTOM_HOST_FORBIDDEN",
    public readonly httpStatus: 400 | 403 | 404 | 409 | 503,
  ) {
    super(message);
  }
}

/** Конфигурационная ошибка одного route: ретраи бессмысленны, fallback допустим. */
export class LlmRouteUnavailableError extends LlmError {
  constructor(
    message: string,
    public readonly connectionId: string,
  ) {
    super(message);
  }
}

export type LlmProtocol = "openai-compatible" | "anthropic" | "google";

export interface LlmProviderDefinition {
  id: string;
  title: string;
  category: "provider" | "aggregator" | "custom";
  protocol: LlmProtocol;
  baseUrl: string;
  customBaseUrl?: boolean;
}

/** Preset-ы содержат только transport; model ID намеренно отсутствуют. */
export const LLM_PROVIDERS: readonly LlmProviderDefinition[] = [
  {
    id: "openai",
    title: "OpenAI",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
  },
  {
    id: "anthropic",
    title: "Anthropic",
    category: "provider",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
  },
  {
    id: "google",
    title: "Google Gemini",
    category: "provider",
    protocol: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  {
    id: "xai",
    title: "xAI",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.x.ai/v1",
  },
  {
    id: "mistral",
    title: "Mistral",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.mistral.ai/v1",
  },
  {
    id: "cohere",
    title: "Cohere",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.cohere.com/compatibility/v1",
  },
  {
    id: "groq",
    title: "Groq",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
  },
  {
    id: "deepseek",
    title: "DeepSeek",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.deepseek.com",
  },
  {
    id: "qwen",
    title: "Qwen / Alibaba Model Studio",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  },
  {
    id: "zai",
    title: "Z.ai / GLM",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.z.ai/api/paas/v4",
  },
  {
    id: "moonshot",
    title: "Kimi / Moonshot",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.moonshot.ai/v1",
  },
  {
    id: "minimax",
    title: "MiniMax",
    category: "provider",
    protocol: "openai-compatible",
    baseUrl: "https://api.minimax.io/v1",
  },
  {
    id: "openrouter",
    title: "OpenRouter",
    category: "aggregator",
    protocol: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "together",
    title: "Together AI",
    category: "aggregator",
    protocol: "openai-compatible",
    baseUrl: "https://api.together.xyz/v1",
  },
  {
    id: "fireworks",
    title: "Fireworks AI",
    category: "aggregator",
    protocol: "openai-compatible",
    baseUrl: "https://api.fireworks.ai/inference/v1",
  },
  {
    id: "custom-openai",
    title: "Custom OpenAI-compatible",
    category: "custom",
    protocol: "openai-compatible",
    baseUrl: "",
    customBaseUrl: true,
  },
];

const MODEL_CACHE_TTL_MS = 6 * 60 * 60_000;
const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
]);

function providerById(id: string): LlmProviderDefinition {
  const provider = LLM_PROVIDERS.find((item) => item.id === id);
  if (!provider) throw new LlmError("Неизвестный LLM-провайдер");
  return provider;
}

function isPrivateIp(host: string): boolean {
  const version = isIP(host);
  if (version === 4) {
    const [a = -1, b = -1, c = -1] = host.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168 || (b === 0 && c === 2))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  if (version === 6) {
    const value = host.toLowerCase();
    if (value.startsWith("::ffff:")) {
      return isPrivateIp(value.slice("::ffff:".length));
    }
    return (
      value === "::" ||
      value === "::1" ||
      value.startsWith("fc") ||
      value.startsWith("fd") ||
      value.startsWith("fe8") ||
      value.startsWith("fe9") ||
      value.startsWith("fea") ||
      value.startsWith("feb") ||
      value.startsWith("ff") ||
      value.startsWith("2001:db8:")
    );
  }
  return false;
}

/** Custom endpoint не должен превращать control-plane в SSRF-proxy. */
export function validateBaseUrl(raw: string, isCustom: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LlmError("Невалидный URL LLM-подключения");
  }
  if (url.protocol !== "https:") {
    throw new LlmError(
      "Для пользовательского LLM endpoint разрешён только HTTPS",
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new LlmError(
      "LLM endpoint не должен содержать credentials, query или fragment",
    );
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTS.has(host) || isPrivateIp(host)) {
    throw new LlmError("Локальные, private и metadata endpoint запрещены");
  }
  if (!isCustom && url.pathname === "/")
    return url.toString().replace(/\/$/, "");
  return url.toString().replace(/\/$/, "");
}

export async function assertCustomEndpointAllowed(
  baseUrl: string,
  allowedHosts: readonly string[],
  lookupImpl: (
    hostname: string,
    options: { all: true; verbatim: true },
  ) => Promise<Array<{ address: string; family: number }>> = lookup as (
    hostname: string,
    options: { all: true; verbatim: true },
  ) => Promise<Array<{ address: string; family: number }>>,
): Promise<void> {
  const normalized = validateBaseUrl(baseUrl, true);
  const host = new URL(normalized).hostname.toLowerCase();
  if (!allowedHosts.includes(host)) {
    throw new LlmSettingsError(
      `Custom LLM host ${host} не входит в QA_LLM_CUSTOM_HOST_ALLOWLIST`,
      "CUSTOM_HOST_FORBIDDEN",
      403,
    );
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupImpl(host, { all: true, verbatim: true });
  } catch {
    throw new LlmSettingsError(
      `Не удалось разрешить DNS custom LLM host ${host}`,
      "VALIDATION",
      400,
    );
  }
  if (
    addresses.length === 0 ||
    addresses.some((entry) => isPrivateIp(entry.address))
  ) {
    throw new LlmSettingsError(
      "Custom LLM host разрешается в private, reserved или metadata адрес",
      "CUSTOM_HOST_FORBIDDEN",
      403,
    );
  }
}

function endpoint(
  connection: Pick<LlmConnectionDoc, "providerId" | "baseUrl">,
): LlmProviderDefinition {
  const provider = providerById(connection.providerId);
  return provider;
}

function authHeaders(
  provider: LlmProviderDefinition,
  secret: string,
): Record<string, string> {
  if (provider.protocol === "anthropic") {
    return { "x-api-key": secret, "anthropic-version": "2023-06-01" };
  }
  return { authorization: `Bearer ${secret}` };
}

function retryAfterMs(
  headers: Headers | Record<string, string> | undefined,
): number | undefined {
  if (!headers) return undefined;
  const raw =
    headers instanceof Headers
      ? headers.get("retry-after")
      : (headers["retry-after"] ?? headers["Retry-After"]);
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(seconds * 1000, 30_000);
  const at = Date.parse(raw);
  return Number.isFinite(at)
    ? Math.min(Math.max(at - Date.now(), 0), 30_000)
    : undefined;
}

function safeError(status: number, headers?: Headers): LlmUpstreamError {
  return new LlmUpstreamError(
    `LLM upstream вернул HTTP ${status}`,
    status,
    retryAfterMs(headers),
  );
}

function normalizeSdkError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (InvalidPromptError.isInstance(error)) {
    return new LlmRequestError(`Невалидный LLM-запрос: ${error.message}`);
  }
  if (APICallError.isInstance(error)) {
    return new LlmUpstreamError(
      `LLM upstream не выполнил запрос: ${error.message}`,
      error.statusCode,
      retryAfterMs(error.responseHeaders),
      error.isRetryable,
    );
  }
  if ((error as Error | undefined)?.name === "AbortError") {
    return new LlmUpstreamError(
      "LLM-запрос превысил таймаут",
      408,
      undefined,
      true,
    );
  }
  const value = error as {
    message?: unknown;
    statusCode?: unknown;
    responseHeaders?: unknown;
    isRetryable?: unknown;
  };
  const status =
    typeof value.statusCode === "number" ? value.statusCode : undefined;
  const headers =
    value.responseHeaders instanceof Headers
      ? value.responseHeaders
      : value.responseHeaders && typeof value.responseHeaders === "object"
        ? (value.responseHeaders as Record<string, string>)
        : undefined;
  const message =
    typeof value.message === "string" ? value.message : String(error);
  return new LlmUpstreamError(
    `LLM запрос не удался: ${message}`,
    status,
    retryAfterMs(headers),
    typeof value.isRetryable === "boolean" ? value.isRetryable : undefined,
  );
}

export interface LlmModelInfo {
  modelId: string;
  name: string;
  capabilities?: string[];
  free?: boolean;
}

export async function fetchProviderModels(
  connection: Pick<LlmConnectionDoc, "providerId" | "baseUrl">,
  secret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmModelInfo[]> {
  const provider = endpoint(connection);
  const base = connection.baseUrl.replace(/\/+$/, "");
  let url: string;
  let headers: Record<string, string> = authHeaders(provider, secret);
  if (provider.protocol === "anthropic") {
    url = `${base}/v1/models?limit=1000`;
  } else if (provider.protocol === "google") {
    url = `${base}/models?key=${encodeURIComponent(secret)}`;
    headers = {};
  } else {
    url = `${base}/models`;
  }
  const res = await fetchImpl(url, { headers, redirect: "error" });
  if (!res.ok) throw safeError(res.status, res.headers);
  const body = (await res.json()) as {
    data?: Array<{
      id?: string;
      name?: string;
      owned_by?: string;
      pricing?: { prompt?: string; completion?: string };
    }>;
    models?: Array<{
      name?: string;
      displayName?: string;
      supportedGenerationMethods?: string[];
    }>;
  };
  if (provider.protocol === "google") {
    return (body.models ?? [])
      .map((model) => ({
        modelId: (model.name ?? "").replace(/^models\//, ""),
        name: model.displayName ?? model.name ?? "",
        capabilities: model.supportedGenerationMethods ?? [],
      }))
      .filter((model) => model.modelId !== "");
  }
  return (body.data ?? [])
    .map((model) => ({
      modelId: model.id ?? "",
      name: model.name ?? model.id ?? "",
      // OpenRouter publishes zero pricing for genuinely free routes.
      ...(model.pricing?.prompt === "0" && model.pricing?.completion === "0"
        ? { free: true }
        : {}),
    }))
    .filter((model) => model.modelId !== "");
}

export const LLM_PROBE_CONTRACT_VERSION = 2;
const LLM_PROBE_TOKEN = "QA_SYSTEM_OK";

export interface LlmProbeResult {
  latencyMs: number;
  requestedModelId: string;
  resolvedModelId?: string;
  contractVersion: number;
}

export async function probeProvider(
  connection: Pick<LlmConnectionDoc, "providerId" | "baseUrl">,
  secret: string,
  modelId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmProbeResult> {
  const started = Date.now();
  const result = await completeProvider(
    connection,
    secret,
    modelId,
    {
      instructions:
        `Это проверка совместимости. Ответь только ${LLM_PROBE_TOKEN} ` +
        "без пояснений и оформления.",
      messages: [
        { role: "user", content: "Выполни проверку системной инструкции." },
      ],
      temperature: 0,
      // У reasoning-моделей OpenRouter часть бюджета может уйти во внутренние
      // токены до появления короткого видимого ответа.
      maxOutputTokens: 128,
      timeoutMs: 30_000,
    },
    fetchImpl,
  );
  if (result.text.trim() !== LLM_PROBE_TOKEN) {
    throw new LlmRequestError(
      "Модель ответила, но не выполнила системную инструкцию проверки",
    );
  }
  return {
    latencyMs: Date.now() - started,
    requestedModelId: modelId,
    ...(result.resolvedModelId
      ? { resolvedModelId: result.resolvedModelId }
      : {}),
    contractVersion: LLM_PROBE_CONTRACT_VERSION,
  };
}

export interface ProviderCompletion {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  requestedModelId: string;
  resolvedModelId?: string;
}

export interface ProviderCompletionRequest {
  instructions?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  temperature?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
  /** Optional caller cancellation; used by the interactive AI-agent runtime. */
  abortSignal?: AbortSignal;
}

function providerLanguageModel(
  connection: Pick<LlmConnectionDoc, "providerId" | "baseUrl">,
  secret: string,
  modelId: string,
  fetchImpl: typeof fetch,
): LanguageModel {
  const baseURL = connection.baseUrl.replace(/\/+$/, "");
  const safeFetch: typeof fetch = (input, init) =>
    fetchImpl(input, { ...init, redirect: "error" });

  if (connection.providerId === "openai") {
    return createOpenAI({
      apiKey: secret,
      baseURL,
      fetch: safeFetch,
    }).chat(modelId);
  }
  if (connection.providerId === "anthropic") {
    return createAnthropic({
      apiKey: secret,
      baseURL,
      fetch: safeFetch,
    })(modelId);
  }
  if (connection.providerId === "google") {
    return createGoogle({
      apiKey: secret,
      baseURL,
      fetch: safeFetch,
    })(modelId);
  }
  return createOpenAICompatible({
    name: connection.providerId,
    apiKey: secret,
    baseURL,
    fetch: safeFetch,
  })(modelId);
}

/** Единый text-only transport поверх provider-specific AI SDK adapters. */
export async function completeProvider(
  connection: Pick<LlmConnectionDoc, "providerId" | "baseUrl">,
  secret: string,
  modelId: string,
  request: ProviderCompletionRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderCompletion> {
  try {
    const result = await generateText({
      model: providerLanguageModel(connection, secret, modelId, fetchImpl),
      ...(request.instructions ? { instructions: request.instructions } : {}),
      messages: request.messages,
      temperature: request.temperature ?? 0,
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      timeout: request.timeoutMs ?? 60_000,
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
      maxRetries: 0,
    });
    if (result.rawFinishReason === "error" || result.finishReason === "error") {
      throw new LlmUpstreamError("LLM upstream завершил генерацию с ошибкой");
    }
    if (!result.text.trim()) throw new LlmError("LLM вернул пустой ответ");
    return {
      text: result.text,
      requestedModelId: modelId,
      ...(result.response.modelId
        ? { resolvedModelId: result.response.modelId }
        : {}),
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      },
    };
  } catch (error) {
    throw normalizeSdkError(error);
  }
}

export interface MaskedLlmConnection {
  id: string;
  scope: LlmScope;
  providerId: string;
  name: string;
  baseUrl: string;
  secretMask: string;
  enabled: boolean;
  updatedAt: Date;
  lastCheckedAt?: Date;
  lastCheck?: LlmConnectionDoc["lastCheck"];
}

function masked(doc: LlmConnectionDoc, key: string): MaskedLlmConnection {
  return {
    id: String(doc._id),
    scope: doc.scope,
    providerId: doc.providerId,
    name: doc.name,
    baseUrl: doc.baseUrl,
    secretMask: maskSecret(decrypt(doc.secretEnc, key)),
    enabled: doc.enabled,
    updatedAt: doc.updatedAt,
    ...(doc.lastCheckedAt ? { lastCheckedAt: doc.lastCheckedAt } : {}),
    ...(doc.lastCheck ? { lastCheck: doc.lastCheck } : {}),
  };
}

export class LlmSettingsStore {
  constructor(
    private readonly store: Store,
    private readonly key: string,
    private readonly customHostAllowlist: readonly string[] = [],
  ) {}

  private requireKey(): void {
    if (!isKeyConfigured(this.key)) {
      throw new LlmSettingsError(
        "QA_VAULT_KEY обязателен для сохранения LLM-ключей",
        "VAULT_UNCONFIGURED",
        503,
      );
    }
  }

  private async scopeFilter(scope: LlmScope): Promise<Record<string, unknown>> {
    if (scope === "platform") return { scope: "platform" };
    return {
      scope: "project",
      projectId: await getActiveProjectId(this.store),
    };
  }

  /** Платформенные подключения видны всем проектам, project — только активному. */
  private async visibleConnectionFilter(
    id?: string,
  ): Promise<Record<string, unknown>> {
    const projectId = await getActiveProjectId(this.store);
    return {
      ...(id ? { _id: new ObjectId(id) } : {}),
      $or: [{ scope: "platform" }, { scope: "project", projectId }],
    };
  }

  async listConnections(): Promise<MaskedLlmConnection[]> {
    this.requireKey();
    const projectId = await getActiveProjectId(this.store);
    const docs = await this.store.llmConnections
      .find({ $or: [{ scope: "platform" }, { scope: "project", projectId }] })
      .sort({ scope: 1, name: 1 })
      .toArray();
    return docs.map((doc) => masked(doc, this.key));
  }

  async saveConnection(input: {
    scope: LlmScope;
    providerId: string;
    name: string;
    baseUrl?: string;
    secret?: string;
    enabled?: boolean;
  }): Promise<MaskedLlmConnection> {
    this.requireKey();
    const provider = providerById(input.providerId);
    const name = input.name.trim();
    if (!name) throw new LlmError("Название подключения обязательно");
    const baseUrl = provider.customBaseUrl
      ? validateBaseUrl(input.baseUrl ?? "", true)
      : provider.baseUrl;
    if (provider.customBaseUrl) {
      await assertCustomEndpointAllowed(baseUrl, this.customHostAllowlist);
    }
    const filter = await this.scopeFilter(input.scope);
    const now = new Date();
    if (!input.secret?.trim())
      throw new LlmError("API-ключ обязателен для нового подключения");
    const doc: LlmConnectionDoc = {
      scope: input.scope,
      ...(input.scope === "project"
        ? { projectId: await getActiveProjectId(this.store) }
        : {}),
      providerId: input.providerId,
      name,
      baseUrl,
      secretEnc: encrypt(input.secret.trim(), this.key),
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    };
    const result = await this.store.llmConnections.insertOne(doc);
    doc._id = result.insertedId;
    return masked(doc, this.key);
  }

  async updateConnection(
    id: string,
    input: {
      name?: string;
      baseUrl?: string;
      secret?: string;
      enabled?: boolean;
    },
  ): Promise<MaskedLlmConnection> {
    this.requireKey();
    if (!ObjectId.isValid(id)) {
      throw new LlmSettingsError(
        "Невалидный id подключения",
        "VALIDATION",
        400,
      );
    }
    const current = await this.store.llmConnections.findOne(
      await this.visibleConnectionFilter(id),
    );
    if (!current) {
      throw new LlmSettingsError(
        "LLM-подключение не найдено",
        "NOT_FOUND",
        404,
      );
    }
    const provider = providerById(current.providerId);
    const update: Partial<LlmConnectionDoc> = { updatedAt: new Date() };
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new LlmError("Название подключения обязательно");
      update.name = name;
    }
    if (input.baseUrl !== undefined) {
      if (!provider.customBaseUrl) {
        throw new LlmError("Endpoint preset-провайдера нельзя изменить");
      }
      const baseUrl = validateBaseUrl(input.baseUrl, true);
      await assertCustomEndpointAllowed(baseUrl, this.customHostAllowlist);
      update.baseUrl = baseUrl;
    }
    const secretChanged =
      input.secret !== undefined && input.secret.trim() !== "";
    if (secretChanged)
      update.secretEnc = encrypt(input.secret!.trim(), this.key);
    if (input.enabled !== undefined) update.enabled = input.enabled;
    const endpointChanged =
      update.baseUrl !== undefined && update.baseUrl !== current.baseUrl;
    if (secretChanged || endpointChanged) {
      await this.store.llmModels.deleteMany({ connectionId: id });
    }
    await this.store.llmConnections.updateOne(
      { _id: current._id },
      {
        $set: update,
        ...(secretChanged || endpointChanged
          ? { $unset: { lastCheckedAt: "", lastCheck: "" } }
          : {}),
      },
    );
    return masked(
      {
        ...current,
        ...update,
        ...(secretChanged || endpointChanged
          ? { lastCheckedAt: undefined, lastCheck: undefined }
          : {}),
      },
      this.key,
    );
  }

  async deleteConnection(id: string): Promise<boolean> {
    this.requireKey();
    if (!ObjectId.isValid(id)) throw new LlmError("Невалидный id подключения");
    const referenced = await this.store.llmPolicies.findOne({
      "routes.connectionId": id,
    });
    if (referenced) {
      throw new LlmSettingsError(
        "Подключение используется маршрутом; сначала измени политику",
        "CONFLICT",
        409,
      );
    }
    const result = await this.store.llmConnections.deleteOne(
      await this.visibleConnectionFilter(id),
    );
    await this.store.llmModels.deleteMany({ connectionId: id });
    return result.deletedCount === 1;
  }

  async refreshModels(
    id: string,
    force = false,
  ): Promise<LlmModelSnapshotDoc[]> {
    this.requireKey();
    if (!ObjectId.isValid(id)) throw new LlmError("Невалидный id подключения");
    const connection = await this.store.llmConnections.findOne(
      await this.visibleConnectionFilter(id),
    );
    if (!connection) throw new LlmError("LLM-подключение не найдено");
    if (providerById(connection.providerId).customBaseUrl) {
      await assertCustomEndpointAllowed(
        connection.baseUrl,
        this.customHostAllowlist,
      );
    }
    const existing = await this.store.llmModels
      .find({ connectionId: id })
      .toArray();
    const upstream = existing.filter((item) => item.source === "upstream");
    const fresh =
      upstream.length > 0 &&
      upstream.every(
        (item) => Date.now() - item.refreshedAt.getTime() < MODEL_CACHE_TTL_MS,
      );
    if (!force && fresh) return existing;
    const models = await fetchProviderModels(
      connection,
      decrypt(connection.secretEnc, this.key),
    );
    const now = new Date();
    await this.store.llmModels.deleteMany({
      connectionId: id,
      source: "upstream",
    });
    if (models.length > 0) {
      await this.store.llmModels.insertMany(
        models.map((model) => ({
          connectionId: id,
          modelId: model.modelId,
          name: model.name,
          ...(model.capabilities ? { capabilities: model.capabilities } : {}),
          ...(model.free === true ? { free: true } : {}),
          source: "upstream" as const,
          refreshedAt: now,
        })),
      );
    }
    return this.store.llmModels
      .find({ connectionId: id })
      .sort({ name: 1 })
      .toArray();
  }

  async listModels(id: string): Promise<LlmModelSnapshotDoc[]> {
    this.requireKey();
    const models = await this.store.llmModels
      .find({ connectionId: id })
      .sort({ name: 1 })
      .toArray();
    if (
      models.length === 0 ||
      models.some(
        (model) =>
          Date.now() - model.refreshedAt.getTime() >= MODEL_CACHE_TTL_MS,
      )
    )
      return this.refreshModels(id);
    return models;
  }

  /** Ручной ID — только аварийный путь, когда upstream ещё не публикует модель. */
  async addManualModel(
    id: string,
    modelId: string,
  ): Promise<LlmModelSnapshotDoc> {
    this.requireKey();
    if (!ObjectId.isValid(id) || !modelId.trim())
      throw new LlmError("Нужны корректные connectionId и modelId");
    const connection = await this.store.llmConnections.findOne(
      await this.visibleConnectionFilter(id),
    );
    if (!connection) throw new LlmError("LLM-подключение не найдено");
    const doc: LlmModelSnapshotDoc = {
      connectionId: id,
      modelId: modelId.trim(),
      name: modelId.trim(),
      source: "manual",
      refreshedAt: new Date(),
    };
    await this.store.llmModels.updateOne(
      { connectionId: id, modelId: doc.modelId },
      { $set: doc },
      { upsert: true },
    );
    return doc;
  }

  async probe(
    id: string,
    modelId: string,
  ): Promise<{ ok: true } & LlmProbeResult> {
    this.requireKey();
    if (!ObjectId.isValid(id) || !modelId.trim())
      throw new LlmError("Нужны корректные connectionId и modelId");
    const connection = await this.store.llmConnections.findOne(
      await this.visibleConnectionFilter(id),
    );
    if (!connection) throw new LlmError("LLM-подключение не найдено");
    const requestedModelId = modelId.trim();
    try {
      if (providerById(connection.providerId).customBaseUrl) {
        await assertCustomEndpointAllowed(
          connection.baseUrl,
          this.customHostAllowlist,
        );
      }
      const result = await probeProvider(
        connection,
        decrypt(connection.secretEnc, this.key),
        requestedModelId,
      );
      await this.store.llmConnections.updateOne(
        { _id: connection._id },
        {
          $set: {
            lastCheckedAt: new Date(),
            lastCheck: {
              ok: true,
              message: "Совместимость системной инструкции проверена",
              modelId: requestedModelId,
              ...(result.resolvedModelId
                ? { resolvedModelId: result.resolvedModelId }
                : {}),
              latencyMs: result.latencyMs,
              contractVersion: result.contractVersion,
            },
          },
        },
      );
      return { ok: true, ...result };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Проверка модели не удалась";
      await this.store.llmConnections.updateOne(
        { _id: connection._id },
        {
          $set: {
            lastCheckedAt: new Date(),
            lastCheck: {
              ok: false,
              message,
              modelId: requestedModelId,
              contractVersion: LLM_PROBE_CONTRACT_VERSION,
            },
          },
        },
      );
      throw error;
    }
  }

  async listPolicies(): Promise<LlmPolicyDoc[]> {
    const projectId = await getActiveProjectId(this.store);
    return this.store.llmPolicies
      .find({ $or: [{ scope: "platform" }, { scope: "project", projectId }] })
      .sort({ scope: 1, feature: 1, tier: 1 })
      .toArray();
  }

  async savePolicy(input: {
    scope: LlmScope;
    feature: LlmFeature;
    tier: LlmTier;
    routes: LlmRouteRef[];
  }): Promise<LlmPolicyDoc> {
    if (input.routes.length === 0 || input.routes.length > 5)
      throw new LlmError("Маршрут должен содержать от 1 до 5 моделей");
    const unique = new Set(
      input.routes.map((route) => `${route.connectionId}:${route.modelId}`),
    );
    if (unique.size !== input.routes.length)
      throw new LlmError("В маршруте не должно быть дублей моделей");
    for (const route of input.routes) {
      if (!ObjectId.isValid(route.connectionId) || !route.modelId.trim())
        throw new LlmError("Невалидный маршрут модели");
      const connection = await this.store.llmConnections.findOne(
        await this.visibleConnectionFilter(route.connectionId),
      );
      if (!connection || !connection.enabled)
        throw new LlmError("Маршрут ссылается на недоступное подключение");
    }
    const filter = await this.scopeFilter(input.scope);
    const now = new Date();
    const doc: LlmPolicyDoc = {
      scope: input.scope,
      ...(input.scope === "project"
        ? { projectId: await getActiveProjectId(this.store) }
        : {}),
      feature: input.feature,
      tier: input.tier,
      routes: input.routes,
      updatedAt: now,
    };
    await this.store.llmPolicies.updateOne(
      { ...filter, feature: input.feature, tier: input.tier },
      { $set: doc },
      { upsert: true },
    );
    return doc;
  }

  async deletePolicy(
    scope: LlmScope,
    feature: LlmFeature,
    tier: LlmTier,
  ): Promise<boolean> {
    const filter = await this.scopeFilter(scope);
    const result = await this.store.llmPolicies.deleteOne({
      ...filter,
      feature,
      tier,
    });
    return result.deletedCount === 1;
  }

  async resolve(
    feature: Exclude<LlmFeature, "default">,
    tier: LlmTier,
  ): Promise<LlmRouteRef[] | null> {
    const projectId = await getActiveProjectId(this.store);
    const candidates: Array<
      Pick<LlmPolicyDoc, "scope" | "feature" | "tier"> & { projectId?: string }
    > = [
      { scope: "project", projectId, feature, tier },
      { scope: "project", projectId, feature: "default", tier },
      ...(tier === "advanced"
        ? [
            {
              scope: "project" as const,
              projectId,
              feature,
              tier: "standard" as const,
            },
            {
              scope: "project" as const,
              projectId,
              feature: "default" as const,
              tier: "standard" as const,
            },
          ]
        : []),
      { scope: "platform", feature, tier },
      { scope: "platform", feature: "default", tier },
      ...(tier === "advanced"
        ? [
            { scope: "platform" as const, feature, tier: "standard" as const },
            {
              scope: "platform" as const,
              feature: "default" as const,
              tier: "standard" as const,
            },
          ]
        : []),
    ];
    for (const candidate of candidates) {
      const policy = await this.store.llmPolicies.findOne(candidate);
      if (policy?.routes.length) return policy.routes;
    }
    return null;
  }

  async connectionWithSecret(
    id: string,
  ): Promise<{ connection: LlmConnectionDoc; secret: string }> {
    this.requireKey();
    if (!ObjectId.isValid(id)) throw new LlmError("Невалидный id подключения");
    const connection = await this.store.llmConnections.findOne(
      await this.visibleConnectionFilter(id),
    );
    if (!connection) {
      throw new LlmRouteUnavailableError("LLM-подключение не найдено", id);
    }
    if (!connection.enabled) {
      throw new LlmRouteUnavailableError("LLM-подключение отключено", id);
    }
    if (providerById(connection.providerId).customBaseUrl) {
      await assertCustomEndpointAllowed(
        connection.baseUrl,
        this.customHostAllowlist,
      );
    }
    return { connection, secret: decrypt(connection.secretEnc, this.key) };
  }
}

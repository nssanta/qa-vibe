import { apiFetch } from "../api";

export type LlmScope = "platform" | "project";
export type LlmTier = "standard" | "advanced";
export type LlmFeature = "default" | "draft" | "agent" | "diagnose";

export interface LlmProvider {
  id: string;
  title: string;
  category: "provider" | "aggregator" | "custom";
  protocol: string;
  baseUrl: string;
  customBaseUrl?: boolean;
}

export interface LlmConnection {
  id: string;
  scope: LlmScope;
  providerId: string;
  name: string;
  baseUrl: string;
  secretMask: string;
  enabled: boolean;
  updatedAt: string;
  lastCheckedAt?: string;
  lastCheck?: {
    ok: boolean;
    message: string;
    modelId?: string;
    resolvedModelId?: string;
    latencyMs?: number;
    contractVersion?: number;
  };
}

export interface LlmModel {
  connectionId: string;
  modelId: string;
  name: string;
  capabilities?: string[];
  free?: boolean;
  source: "upstream" | "manual";
  refreshedAt: string;
}

export interface LlmRoute {
  connectionId: string;
  modelId: string;
}
export interface LlmPolicy {
  _id?: string;
  scope: LlmScope;
  feature: LlmFeature;
  tier: LlmTier;
  routes: LlmRoute[];
  updatedAt: string;
}

export function listLlmProviders(
  signal?: AbortSignal,
): Promise<{ providers: LlmProvider[] }> {
  return apiFetch("/llm/providers", { signal });
}
export function listLlmConnections(
  signal?: AbortSignal,
): Promise<{ connections: LlmConnection[] }> {
  return apiFetch("/llm/connections", { signal });
}
export function saveLlmConnection(body: {
  id?: string;
  scope?: LlmScope;
  providerId?: string;
  name?: string;
  baseUrl?: string;
  secret?: string;
  enabled?: boolean;
}): Promise<{ connection: LlmConnection }> {
  const { id, ...payload } = body;
  return apiFetch(`/llm/connections${id ? `/${encodeURIComponent(id)}` : ""}`, {
    method: id ? "PATCH" : "POST",
    body: JSON.stringify(payload),
  });
}
export function removeLlmConnection(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/llm/connections/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
export function listLlmModels(
  id: string,
  signal?: AbortSignal,
): Promise<{ models: LlmModel[] }> {
  return apiFetch(`/llm/connections/${encodeURIComponent(id)}/models`, {
    signal,
  });
}
export function refreshLlmModels(id: string): Promise<{ models: LlmModel[] }> {
  return apiFetch(`/llm/connections/${encodeURIComponent(id)}/models/refresh`, {
    method: "POST",
  });
}
export function addManualLlmModel(
  id: string,
  modelId: string,
): Promise<{ model: LlmModel }> {
  return apiFetch(`/llm/connections/${encodeURIComponent(id)}/models`, {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}
export function probeLlmConnection(
  id: string,
  modelId: string,
): Promise<{
  ok: true;
  latencyMs: number;
  requestedModelId: string;
  resolvedModelId?: string;
  contractVersion: number;
}> {
  return apiFetch(`/llm/connections/${encodeURIComponent(id)}/probe`, {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}
export function listLlmPolicies(
  signal?: AbortSignal,
): Promise<{ policies: LlmPolicy[] }> {
  return apiFetch("/llm/policies", { signal });
}
export function saveLlmPolicy(body: {
  scope: LlmScope;
  feature: LlmFeature;
  tier: LlmTier;
  routes: LlmRoute[];
}): Promise<{ policy: LlmPolicy }> {
  return apiFetch("/llm/policies", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}
export function removeLlmPolicy(
  scope: LlmScope,
  feature: LlmFeature,
  tier: LlmTier,
): Promise<{ ok: boolean }> {
  return apiFetch(`/llm/policies/${scope}/${feature}/${tier}`, {
    method: "DELETE",
  });
}
export function compareLlm(
  prompt: string,
  routes: LlmRoute[],
): Promise<{
  results: Array<
    LlmRoute & {
      ok: boolean;
      text?: string;
      error?: string;
      latencyMs: number;
      resolvedModelId?: string;
      usage?: { inputTokens?: number; outputTokens?: number };
    }
  >;
}> {
  return apiFetch("/llm/compare", {
    method: "POST",
    body: JSON.stringify({ prompt, routes }),
  });
}

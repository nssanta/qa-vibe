import { Router } from "express";
import type { LlmFeature, LlmScope, LlmTier } from "../../store/types.js";
import {
  LLM_PROVIDERS,
  LlmSettingsError,
  LlmSettingsStore,
  LlmUpstreamError,
  completeProvider,
} from "../../llm/settings.js";
import { LlmError } from "../../llm/client.js";

const FEATURES: readonly LlmFeature[] = [
  "default",
  "draft",
  "agent",
  "diagnose",
];
const TIERS: readonly LlmTier[] = ["standard", "advanced"];
const SCOPES: readonly LlmScope[] = ["platform", "project"];

function fail(
  res: { status: (n: number) => { json: (v: unknown) => void } },
  err: unknown,
): void {
  const message = err instanceof LlmError ? err.message : "LLM settings error";
  const status =
    err instanceof LlmSettingsError
      ? err.httpStatus
      : err instanceof LlmUpstreamError
        ? 502
        : err instanceof LlmError
          ? 400
          : 500;
  res.status(status).json({
    error: message,
    ...(err instanceof LlmSettingsError ? { code: err.code } : {}),
  });
}

/** HTTP CRUD центрального раздела «Настройки LLM». */
export function llmSettingsRouter(deps: {
  settings: LlmSettingsStore;
}): Router {
  const r = Router();

  r.get("/llm/providers", (_req, res) =>
    res.json({ providers: LLM_PROVIDERS }),
  );

  r.get("/llm/connections", async (_req, res) => {
    try {
      res.json({ connections: await deps.settings.listConnections() });
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/llm/connections", async (req, res) => {
    const body = req.body as {
      scope?: LlmScope;
      providerId?: string;
      name?: string;
      baseUrl?: string;
      secret?: string;
      enabled?: boolean;
    };
    if (
      !body.scope ||
      !SCOPES.includes(body.scope) ||
      !body.providerId ||
      !body.name
    ) {
      res.status(400).json({ error: "scope, providerId и name обязательны" });
      return;
    }
    try {
      res.status(201).json({
        connection: await deps.settings.saveConnection(
          body as Required<Pick<typeof body, "scope" | "providerId" | "name">> &
            typeof body,
        ),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  r.patch("/llm/connections/:id", async (req, res) => {
    const body = req.body as {
      scope?: unknown;
      providerId?: unknown;
      name?: string;
      baseUrl?: string;
      secret?: string;
      enabled?: boolean;
    };
    if (body.scope !== undefined || body.providerId !== undefined) {
      res.status(400).json({
        error: "scope и providerId подключения неизменяемы",
        code: "VALIDATION",
      });
      return;
    }
    if (
      body.name === undefined &&
      body.baseUrl === undefined &&
      body.secret === undefined &&
      body.enabled === undefined
    ) {
      res.status(400).json({
        error: "Нужно передать хотя бы одно изменяемое поле",
        code: "VALIDATION",
      });
      return;
    }
    try {
      res.json({
        connection: await deps.settings.updateConnection(req.params.id, body),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  r.delete("/llm/connections/:id", async (req, res) => {
    try {
      const ok = await deps.settings.deleteConnection(req.params.id);
      res.status(ok ? 200 : 404).json({ ok });
    } catch (err) {
      fail(res, err);
    }
  });

  r.get("/llm/connections/:id/models", async (req, res) => {
    try {
      res.json({ models: await deps.settings.listModels(req.params.id) });
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/llm/connections/:id/models", async (req, res) => {
    const modelId = (req.body as { modelId?: string }).modelId;
    if (!modelId) {
      res.status(400).json({ error: "modelId обязателен" });
      return;
    }
    try {
      res.status(201).json({
        model: await deps.settings.addManualModel(req.params.id, modelId),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/llm/connections/:id/models/refresh", async (req, res) => {
    try {
      res.json({
        models: await deps.settings.refreshModels(req.params.id, true),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/llm/connections/:id/probe", async (req, res) => {
    const modelId = (req.body as { modelId?: string }).modelId;
    if (!modelId) {
      res.status(400).json({ error: "modelId обязателен" });
      return;
    }
    try {
      res.json(await deps.settings.probe(req.params.id, modelId));
    } catch (err) {
      fail(res, err);
    }
  });

  r.get("/llm/policies", async (_req, res) => {
    try {
      res.json({ policies: await deps.settings.listPolicies() });
    } catch (err) {
      fail(res, err);
    }
  });

  r.put("/llm/policies", async (req, res) => {
    const body = req.body as {
      scope?: LlmScope;
      feature?: LlmFeature;
      tier?: LlmTier;
      routes?: Array<{ connectionId?: string; modelId?: string }>;
    };
    if (
      !body.scope ||
      !SCOPES.includes(body.scope) ||
      !body.feature ||
      !FEATURES.includes(body.feature) ||
      !body.tier ||
      !TIERS.includes(body.tier) ||
      !Array.isArray(body.routes) ||
      body.routes.some((route) => !route.connectionId || !route.modelId)
    ) {
      res
        .status(400)
        .json({ error: "scope, feature, tier и routes обязательны" });
      return;
    }
    try {
      res.json({
        policy: await deps.settings.savePolicy({
          scope: body.scope,
          feature: body.feature,
          tier: body.tier,
          routes: body.routes as Array<{
            connectionId: string;
            modelId: string;
          }>,
        }),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  r.delete("/llm/policies/:scope/:feature/:tier", async (req, res) => {
    const scope = req.params.scope as LlmScope;
    const feature = req.params.feature as LlmFeature;
    const tier = req.params.tier as LlmTier;
    if (
      !SCOPES.includes(scope) ||
      !FEATURES.includes(feature) ||
      !TIERS.includes(tier)
    ) {
      res.status(400).json({
        error: "Невалидные scope, feature или tier",
        code: "VALIDATION",
      });
      return;
    }
    try {
      const ok = await deps.settings.deletePolicy(scope, feature, tier);
      res.status(ok ? 200 : 404).json({ ok });
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/llm/compare", async (req, res) => {
    const body = req.body as {
      prompt?: string;
      routes?: Array<{ connectionId?: string; modelId?: string }>;
    };
    if (
      typeof body.prompt !== "string" ||
      body.prompt.trim() === "" ||
      body.prompt.length > 4000 ||
      !Array.isArray(body.routes) ||
      body.routes.length === 0 ||
      body.routes.length > 5 ||
      body.routes.some((route) => !route.connectionId || !route.modelId)
    ) {
      res
        .status(400)
        .json({ error: "Нужны prompt до 4000 символов и от 1 до 5 маршрутов" });
      return;
    }
    const results = await Promise.all(
      body.routes.map(async (route) => {
        const started = Date.now();
        try {
          const { connection, secret } =
            await deps.settings.connectionWithSecret(route.connectionId!);
          const result = await completeProvider(
            connection,
            secret,
            route.modelId!,
            {
              messages: [{ role: "user", content: body.prompt!.trim() }],
              temperature: 0,
              timeoutMs: 60_000,
            },
          );
          return {
            connectionId: route.connectionId,
            modelId: route.modelId,
            ok: true,
            text: result.text,
            ...(result.resolvedModelId
              ? { resolvedModelId: result.resolvedModelId }
              : {}),
            latencyMs: Date.now() - started,
            ...(result.usage ? { usage: result.usage } : {}),
          };
        } catch (err) {
          return {
            connectionId: route.connectionId,
            modelId: route.modelId,
            ok: false,
            error: err instanceof Error ? err.message : "LLM compare error",
            latencyMs: Date.now() - started,
          };
        }
      }),
    );
    res.json({ results });
  });

  return r;
}

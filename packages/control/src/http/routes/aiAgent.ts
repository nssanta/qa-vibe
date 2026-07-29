/**
 * ИИ-агент сборки автотест-сценариев («флагманская фича»): ручной tool-loop
 * (см. `llm/agentLoop.ts`) исполняется АСИНХРОННО в фоне — `POST /ai/agent`
 * сразу отдаёт `sessionId`, прогресс/финал читаются отдельными ручками (для
 * живого лога панели, который делается отдельной задачей — здесь только API).
 */

import { Router } from "express";
import { randomUUID } from "node:crypto";
import type { Store } from "../../store/mongo.js";
import type { LlmClient } from "../../llm/client.js";
import type { WebFetchClient } from "../../llm/webFetch.js";
import type { ExecutionContext, VaultRole } from "../../store/types.js";
import {
  activeProjectListFilter,
  getActiveProjectDoc,
} from "../../store/projects.js";
import {
  runAgentSession,
  type AgentEvent,
  type AgentRunnerLike,
  type AgentSessionInput,
} from "../../llm/agentLoop.js";
import { log } from "../../log.js";

/** Зависимости роутера ИИ-агента. */
export interface AiAgentRouterDeps {
  store: Store;
  /** Путь к catalog.json (для tool inspect{kind:"catalog"}). */
  catalogPath: string;
  /** Раннер (для tool dry_run — узкий интерфейс, см. AgentRunnerLike). */
  runner: AgentRunnerLike;
  webFetch: WebFetchClient;
  /** LLM-клиент (undefined = фича выключена → 503, как /ai/draft и /ai/diagnose). */
  llm?: LlmClient;
  /** Таймаут поллинга dry_run-прогона, мс (см. config.ts agentDryRunTimeoutMs). */
  dryRunTimeoutMs?: number;
}

/**
 * Исполняет сессию в фоне: пишет каждое событие цикла в `ai_agent_events`
 * (монотонный `seq` в рамках сессии) и по завершении — финал в документ
 * сессии `ai_agent_sessions`. Ошибки самого цикла (неожиданное исключение,
 * не пойманное внутри runAgentSession) переводят сессию в status:"error" —
 * фон никогда не роняет процесс control-plane (по аналогии с
 * Runner.onRunFinished — колбэки безопасны, ошибки только логируются).
 */
async function runInBackground(
  deps: {
    store: Store;
    catalogPath: string;
    runner: AgentRunnerLike;
    webFetch: WebFetchClient;
    llm: LlmClient;
    dryRunTimeoutMs?: number;
  },
  sessionId: string,
  input: AgentSessionInput,
): Promise<void> {
  let seq = 0;
  const onEvent = async (event: AgentEvent): Promise<void> => {
    seq += 1;
    const { type, ...rest } = event;
    await deps.store.aiAgentEvents.insertOne({
      sessionId,
      seq,
      ts: new Date(),
      type,
      payload: rest as Record<string, unknown>,
    });
  };

  try {
    const result = await runAgentSession(
      {
        llm: deps.llm,
        webFetch: deps.webFetch,
        store: deps.store,
        catalogPath: deps.catalogPath,
        runner: deps.runner,
        ...(deps.dryRunTimeoutMs
          ? { dryRunTimeoutMs: deps.dryRunTimeoutMs }
          : {}),
      },
      input,
      onEvent,
    );
    await deps.store.aiAgentSessions.updateOne(
      { sessionId },
      {
        $set: {
          status: result.stopReason === "done" ? "done" : "stopped",
          updatedAt: new Date(),
          finishedAt: new Date(),
          stopReason: result.stopReason,
          ...(result.steps ? { steps: result.steps } : {}),
          ...(result.summary ? { summary: result.summary } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
        },
      },
    );
  } catch (err) {
    log.error("ai agent session failed", { sessionId, err: String(err) });
    await deps.store.aiAgentSessions
      .updateOne(
        { sessionId },
        {
          $set: {
            status: "error",
            updatedAt: new Date(),
            finishedAt: new Date(),
            errorMessage: String(err).slice(0, 2000),
          },
        },
      )
      .catch(() => {});
  }
}

/**
 * Роутер ИИ-агента сборки сценариев: `POST /ai/agent` (старт), `GET
 * /ai/agent/:sessionId/events` (живой лог, постранично), `GET
 * /ai/agent/:sessionId` (статус/финал).
 */
export function aiAgentRouter(deps: AiAgentRouterDeps): Router {
  const r = Router();

  r.post("/ai/agent", async (req, res) => {
    if (!deps.llm) {
      res.status(503).json({ error: "LLM не сконфигурирован" });
      return;
    }
    const { description, url, pro, env, accountId, accountRole, sessionName } =
      req.body as {
        description?: string;
        url?: string;
        pro?: boolean;
        env?: string;
        accountId?: string;
        accountRole?: VaultRole;
        sessionName?: string;
      };
    const hasDescription =
      typeof description === "string" && description.trim() !== "";
    const hasUrl = typeof url === "string" && url.trim() !== "";
    if (!hasDescription && !hasUrl) {
      res.status(400).json({ error: "нужен description или url" });
      return;
    }
    const resolvedEnv =
      typeof env === "string" && env.trim() !== "" ? env.trim() : "dev";
    if (
      accountId !== undefined &&
      (typeof accountId !== "string" || accountId.trim() === "")
    ) {
      res.status(400).json({ error: "accountId должен быть непустой строкой" });
      return;
    }
    if (
      accountRole !== undefined &&
      accountRole !== "user" &&
      accountRole !== "admin"
    ) {
      res.status(400).json({ error: "accountRole должен быть user или admin" });
      return;
    }
    const sessionId = randomUUID();
    const now = new Date();
    let executionContext: ExecutionContext | undefined;
    if (
      (deps.store as unknown as { projects?: unknown }).projects !== undefined
    ) {
      const project = await getActiveProjectDoc(deps.store);
      const target =
        project.targets.find((candidate) => candidate.env === resolvedEnv) ??
        project.targets.find(
          (candidate) => candidate.id === project.activeTargetId,
        );
      if (!target || !project._id) {
        res.status(400).json({
          error: `У активного проекта нет цели для окружения ${resolvedEnv}`,
        });
        return;
      }
      executionContext = {
        projectId: String(project._id),
        targetId: target.id,
        target: {
          id: target.id,
          name: target.name,
          env: target.env,
          webUrl: target.webUrl,
          ...(target.apiUrl ? { apiUrl: target.apiUrl } : {}),
          ...(target.adminUrl ? { adminUrl: target.adminUrl } : {}),
          ...(target.endpoints ? { endpoints: { ...target.endpoints } } : {}),
          ...(target.sessionCookieName
            ? { sessionCookieName: target.sessionCookieName }
            : {}),
          ...(target.sessionCookieDomain
            ? { sessionCookieDomain: target.sessionCookieDomain }
            : {}),
        },
        packRefs:
          project.packRefs && project.packRefs.length > 0
            ? project.packRefs.map((ref) => ({ ...ref }))
            : [{ id: "generic-web", version: "1" }],
        ...(typeof accountId === "string"
          ? { accountId: accountId.trim() }
          : {}),
        ...(accountRole ? { accountRole } : {}),
        ...(typeof sessionName === "string" ? { sessionName } : {}),
        safetyMode: "safe",
      };
    }

    try {
      await deps.store.aiAgentSessions.insertOne({
        sessionId,
        status: "running",
        ...(hasDescription ? { description: description!.trim() } : {}),
        ...(hasUrl ? { url: url!.trim() } : {}),
        env: resolvedEnv,
        pro: pro === true,
        ...(typeof accountId === "string"
          ? { accountId: accountId.trim() }
          : {}),
        ...(accountRole ? { accountRole } : {}),
        ...(typeof sessionName === "string" ? { sessionName } : {}),
        ...(executionContext
          ? { projectId: executionContext.projectId }
          : {}),
        ...(executionContext ? { executionContext } : {}),
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      res
        .status(500)
        .json({ error: `не удалось создать сессию: ${String(err)}` });
      return;
    }

    res.status(201).json({ sessionId });
    // Исполнение — асинхронно (fire-and-forget): ответ клиенту уже ушёл,
    // дальше цикл сам пишет события/финал (см. runInBackground выше).
    void runInBackground(
      {
        store: deps.store,
        catalogPath: deps.catalogPath,
        runner: deps.runner,
        webFetch: deps.webFetch,
        llm: deps.llm,
        ...(deps.dryRunTimeoutMs
          ? { dryRunTimeoutMs: deps.dryRunTimeoutMs }
          : {}),
      },
      sessionId,
      {
        description,
        url,
        pro,
        env: resolvedEnv,
        ...(typeof accountId === "string"
          ? { accountId: accountId.trim() }
          : {}),
        ...(accountRole ? { accountRole } : {}),
        ...(typeof sessionName === "string" ? { sessionName } : {}),
        ...(executionContext ? { executionContext } : {}),
      },
    );
  });

  r.get("/ai/agent/:sessionId/events", async (req, res) => {
    const { sessionId } = req.params;
    let after = 0;
    const afterRaw = req.query.after;
    if (typeof afterRaw === "string" && afterRaw !== "") {
      const n = Number(afterRaw);
      if (!Number.isInteger(n) || n < 0) {
        res.status(400).json({ error: "невалидный after" });
        return;
      }
      after = n;
    }
    const scopeFilter = await activeProjectListFilter(deps.store);
    const session = await deps.store.aiAgentSessions.findOne({
      sessionId,
      ...scopeFilter,
    });
    if (!session) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query.limit ?? 200), 1), 500);
    const filter: Record<string, unknown> = { sessionId };
    if (after > 0) filter.seq = { $gt: after };
    const docs = await deps.store.aiAgentEvents
      .find(filter)
      .sort({ seq: 1 })
      .limit(limit)
      .toArray();
    const events = docs.map((d) => ({
      seq: d.seq,
      ts: d.ts,
      type: d.type,
      payload: d.payload,
    }));
    const last = events[events.length - 1];
    res.json({
      events,
      nextAfter: last ? last.seq : after,
      hasMore: events.length === limit,
    });
  });

  r.get("/ai/agent/:sessionId", async (req, res) => {
    const scopeFilter = await activeProjectListFilter(deps.store);
    const doc = await deps.store.aiAgentSessions.findOne({
      sessionId: req.params.sessionId,
      ...scopeFilter,
    });
    if (!doc) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    res.json({ session: doc });
  });

  return r;
}

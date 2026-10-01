/**
 * ИИ-агент сборки автотест-сценариев («флагманская фича»): ручной tool-loop
 * (см. `llm/agentLoop.ts`) исполняется АСИНХРОННО в фоне — `POST /ai/agent`
 * сразу отдаёт `sessionId`, прогресс/финал читаются отдельными ручками (для
 * живого лога панели, который делается отдельной задачей — здесь только API).
 */

import { Router } from "express";
import { managedPlatformsError } from "../../runner/managedPlatforms.js";
import { randomUUID } from "node:crypto";
import type { Store } from "../../store/mongo.js";
import type { LlmClient } from "../../llm/client.js";
import type { WebFetchClient } from "../../llm/webFetch.js";
import type { ExecutionContext, VaultRole } from "../../store/types.js";
import type { Vault } from "../../vault/vault.js";
import {
  activeProjectListFilter,
  getActiveProjectDoc,
  targetRiskClass,
} from "../../store/projects.js";
import {
  runAgentSession,
  safeAgentToolArgs,
  type AgentEvent,
  type AgentRunnerLike,
  type AgentSessionInput,
} from "../../llm/agentLoop.js";
import {
  AgentRuntimeRegistry,
  type AgentSessionRuntime,
} from "../../llm/agentRuntime.js";
import { AgentLiveHub } from "../../live/agentHub.js";
import { parseLiveInput } from "../../live/hub.js";
import {
  AgentBrowserSessionRegistry,
  type AgentBrowserAsset,
  type AgentBrowserSessionRegistryLike,
  type AgentBrowserSessionOpenInput,
  type AgentApprovalRequest,
} from "../../llm/agentBrowserSession.js";
import { resolveAssetPath, testAssetExists } from "../../testAssets/library.js";
import type { TestAssetGenerator } from "../../testAssets/generator.js";
import { log } from "../../log.js";

/** Зависимости роутера ИИ-агента. */
export interface AiAgentRouterDeps {
  store: Store;
  /** Путь к catalog.json (для tool inspect{kind:"catalog"}). */
  catalogPath: string;
  /** Раннер (для tool dry_run — узкий интерфейс, см. AgentRunnerLike). */
  runner: AgentRunnerLike;
  /** Exact account/session material is read here; decrypted state is never stored. */
  vault?: Pick<Vault, "getSession">;
  /** Injectable for deterministic route tests; Playwright registry by default. */
  browserSessions?: AgentBrowserSessionRegistryLike;
  webFetch: WebFetchClient;
  /** LLM-клиент (undefined = фича выключена → 503, как /ai/draft и /ai/diagnose). */
  llm?: LlmClient;
  /** Таймаут поллинга dry_run-прогона, мс (см. config.ts agentDryRunTimeoutMs). */
  dryRunTimeoutMs?: number;
  /** Project test-data root; assets are resolved here, never from browser input. */
  testAssetsDir?: string;
  testAssetGenerator?: TestAssetGenerator;
  /** Optional injectable registries for lifecycle/live route tests. */
  runtimeRegistry?: AgentRuntimeRegistry;
  agentLive?: AgentLiveHub;
}

type HumanRequest =
  | { kind: "approval"; request: AgentApprovalRequest }
  | { kind: "message"; requestId: string; question: string };

type HumanResponse = {
  approved?: boolean;
  message?: string;
  cancelled?: boolean;
};

interface PendingInteraction {
  request: HumanRequest;
  resolve: (response: HumanResponse) => void;
  timer: NodeJS.Timeout;
}

/** In-process continuation gate; browser/session state remains alive while paused. */
class AgentInteractionHub {
  private readonly pending = new Map<string, PendingInteraction>();

  wait(sessionId: string, request: HumanRequest): Promise<HumanResponse> {
    const previous = this.pending.get(sessionId);
    if (previous) {
      clearTimeout(previous.timer);
      previous.resolve({ cancelled: true });
      this.pending.delete(sessionId);
    }
    return new Promise<HumanResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.get(sessionId)?.request === request) {
          this.pending.delete(sessionId);
          resolve({ cancelled: true });
        }
      }, 30 * 60_000);
      timer.unref?.();
      this.pending.set(sessionId, { request, resolve, timer });
    });
  }

  current(sessionId: string): HumanRequest | undefined {
    return this.pending.get(sessionId)?.request;
  }

  respond(sessionId: string, response: HumanResponse): boolean {
    const pending = this.pending.get(sessionId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pending.delete(sessionId);
    pending.resolve(response);
    return true;
  }
}

function storedEvidence(
  evidence:
    | Array<{
        id: string;
        ts: string;
        action: string;
        url: string;
        title: string;
        screenshotId?: string;
        screenshotSha256?: string;
        error?: string;
      }>
    | undefined,
): Array<Record<string, unknown>> | undefined {
  if (!evidence || evidence.length === 0) return undefined;
  return evidence.slice(-30).map((item) => ({
    id: item.id,
    ts: item.ts,
    action: item.action,
    url: item.url,
    title: item.title,
    ...(item.screenshotId ? { screenshotId: item.screenshotId } : {}),
    ...(item.screenshotSha256
      ? { screenshotSha256: item.screenshotSha256 }
      : {}),
    ...(item.error ? { error: item.error } : {}),
  }));
}

/** One ordered, safe event writer shared by the loop and lifecycle HTTP calls. */
class AgentSessionJournal {
  private seq = 0;
  private frameNo = 0;

  constructor(
    private readonly store: Store,
    private readonly sessionId: string,
    private readonly browserSessions: AgentBrowserSessionRegistryLike,
    private readonly live: AgentLiveHub,
  ) {}

  async event(event: AgentEvent): Promise<void> {
    const { type, ...rest } = event;
    const payload = this.safePayload(event, rest as Record<string, unknown>);
    this.seq += 1;
    await this.store.aiAgentEvents.insertOne({
      sessionId: this.sessionId,
      seq: this.seq,
      ts: new Date(),
      type,
      payload,
    });
    if (event.type === "evidence" && event.evidence.screenshotId) {
      const screenshot = this.browserSessions.getScreenshot(
        this.sessionId,
        event.evidence.screenshotId,
      );
      if (screenshot) {
        this.live.publishFrame(this.sessionId, {
          frameNo: ++this.frameNo,
          ts: Date.now(),
          dataBase64: screenshot.body.toString("base64"),
        });
      }
    }
  }

  async lifecycle(
    action: "paused" | "resumed" | "takeover" | "stopped",
    mode: "running" | "paused" | "manual" | "stopped",
  ): Promise<void> {
    await this.event({
      type: "session_lifecycle",
      action,
      mode,
    } as AgentEvent);
  }

  private safePayload(
    event: AgentEvent,
    fallback: Record<string, unknown>,
  ): Record<string, unknown> {
    if (event.type === "tool_call") {
      const args =
        event.args !== null && typeof event.args === "object"
          ? (event.args as Record<string, unknown>)
          : {};
      return { tool: event.tool, args: safeAgentToolArgs(event.tool, args) };
    }
    if (event.type === "tool_result" && event.tool === "generate_fixture") {
      // Fixture result is represented by fixture_generated; never retain a
      // sandbox error/implementation fragment in the generic tool log.
      return {
        tool: event.tool,
        result:
          event.result.includes("упал") || event.result.includes("ошибка")
            ? "Генерация тестового файла не удалась"
            : "Генерация тестового файла завершена",
      };
    }
    if (event.type === "thought") {
      return { thought: event.thought.slice(0, 1200) };
    }
    if (event.type === "retry") {
      return { reason: event.reason.slice(0, 1200) };
    }
    return fallback;
  }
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
    browserSessions: AgentBrowserSessionRegistryLike;
    interactions: AgentInteractionHub;
    runtime: AgentSessionRuntime;
    runtimeRegistry: AgentRuntimeRegistry;
    journal: AgentSessionJournal;
    live: AgentLiveHub;
    onClosed?: () => void;
    browserInput?: AgentBrowserSessionOpenInput;
    dryRunTimeoutMs?: number;
    testAssetGenerator?: TestAssetGenerator;
    testAssetsDir?: string;
  },
  sessionId: string,
  input: AgentSessionInput,
): Promise<void> {
  const onEvent = async (event: AgentEvent): Promise<void> => {
    await deps.journal.event(event);
    if (event.type === "approval_required") {
      await deps.store.aiAgentSessions.updateOne({ sessionId }, {
        $set: {
          status: "approval_required",
          pendingRequest: {
            kind: "approval",
            ...event.request,
          },
          updatedAt: new Date(),
        },
      } as never);
    } else if (event.type === "needs_input") {
      await deps.store.aiAgentSessions.updateOne({ sessionId }, {
        $set: {
          status: "paused",
          pendingRequest: {
            kind: "message",
            requestId: event.requestId,
            question: event.question,
          },
          updatedAt: new Date(),
        },
      } as never);
    } else if (event.type === "resumed") {
      await deps.store.aiAgentSessions.updateOne({ sessionId }, {
        $set: { status: "running", updatedAt: new Date() },
        $unset: { pendingRequest: "" },
      } as never);
    } else if (event.type === "fixture_generated") {
      await deps.store.aiAgentSessions.updateOne({ sessionId }, {
        $push: {
          generatedAssets: {
            id: event.asset.id,
            fileName: event.asset.fileName,
            mimeType: event.asset.mimeType,
            bytes: event.asset.bytes,
            source: event.asset.source,
            lifecycle: event.asset.lifecycle,
            ...(event.asset.expiresAt
              ? { expiresAt: new Date(event.asset.expiresAt) }
              : {}),
          },
        },
        $set: { updatedAt: new Date() },
      } as never);
    }
  };

  try {
    const browserSession = deps.browserInput
      ? await deps.browserSessions.open(deps.browserInput)
      : undefined;
    const result = await runAgentSession(
      {
        llm: deps.llm,
        webFetch: deps.webFetch,
        store: deps.store,
        catalogPath: deps.catalogPath,
        runner: deps.runner,
        ...(browserSession ? { browserSession } : {}),
        ...(deps.testAssetGenerator
          ? { fixtureGenerator: deps.testAssetGenerator }
          : {}),
        ...(deps.testAssetsDir
          ? {
              fixtureBrowserAsset: (asset) => ({
                id: asset.id,
                fileName: asset.fileName,
                mimeType: asset.mimeType,
                bytes: asset.bytes,
                path: resolveAssetPath(deps.testAssetsDir!, asset.storageKey),
              }),
            }
          : {}),
        requestHuman: (request) => deps.interactions.wait(sessionId, request),
        runtime: deps.runtime,
        ...(deps.dryRunTimeoutMs
          ? { dryRunTimeoutMs: deps.dryRunTimeoutMs }
          : {}),
      },
      input,
      onEvent,
    );
    const runtimeMode = deps.runtime.current();
    await deps.store.aiAgentSessions.updateOne({ sessionId }, {
      $set: {
        status:
          runtimeMode === "manual"
            ? "manual"
            : result.stopReason === "done"
              ? "done"
              : "stopped",
        updatedAt: new Date(),
        finishedAt: new Date(),
        stopReason: result.stopReason,
        ...(result.steps ? { steps: result.steps } : {}),
        ...(result.partialSteps ? { partialSteps: result.partialSteps } : {}),
        ...(storedEvidence(result.evidence)
          ? { evidence: storedEvidence(result.evidence) }
          : {}),
        ...(result.summary ? { summary: result.summary } : {}),
        ...(result.detail ? { detail: result.detail } : {}),
        ...(input.assetIds && input.assetIds.length > 0
          ? { assetIds: input.assetIds }
          : {}),
      },
      $unset: { pendingRequest: "" },
    } as never);
  } catch (err) {
    log.error("ai agent session failed", { sessionId, err: String(err) });
    await deps.store.aiAgentSessions
      .updateOne({ sessionId }, {
        $set: {
          status: "error",
          updatedAt: new Date(),
          finishedAt: new Date(),
          errorMessage: String(err).slice(0, 2000),
        },
        $unset: { pendingRequest: "" },
      } as never)
      .catch(() => {});
  } finally {
    deps.interactions.respond(sessionId, { cancelled: true });
    if (deps.runtime.current() !== "manual") {
      await deps.browserSessions.close(sessionId).catch(() => {});
      deps.live.end(
        sessionId,
        deps.runtime.current() === "stopped" ? "stopped" : "ended",
      );
      deps.runtimeRegistry.delete(sessionId);
      deps.onClosed?.();
    }
  }
}

/**
 * Роутер ИИ-агента сборки сценариев: `POST /ai/agent` (старт), `GET
 * /ai/agent/:sessionId/events` (живой лог, постранично), `GET
 * /ai/agent/:sessionId` (статус/финал).
 */
export function aiAgentRouter(deps: AiAgentRouterDeps): Router {
  const r = Router();
  const browserSessions =
    deps.browserSessions ?? new AgentBrowserSessionRegistry();
  const interactions = new AgentInteractionHub();
  const runtimes = deps.runtimeRegistry ?? new AgentRuntimeRegistry();
  const agentLive = deps.agentLive ?? new AgentLiveHub();
  const journals = new Map<string, AgentSessionJournal>();

  r.post("/ai/agent", async (req, res) => {
    const matrixError = managedPlatformsError(req.body?.platforms);
    if (matrixError) {
      res.status(400).json({ error: matrixError });
      return;
    }
    if (!deps.llm) {
      res.status(503).json({ error: "LLM не сконфигурирован" });
      return;
    }
    const {
      description,
      url,
      pro,
      env,
      targetId,
      safetyMode,
      accountId,
      accountRole,
      sessionName,
      assetIds: rawAssetIds,
      fixtureMode,
    } = req.body as {
      description?: string;
      url?: string;
      pro?: boolean;
      env?: string;
      targetId?: string;
      safetyMode?: "safe" | "confirmed";
      accountId?: string;
      accountRole?: VaultRole;
      sessionName?: string;
      assetIds?: unknown;
      fixtureMode?: "auto" | "ask";
    };
    const hasDescription =
      typeof description === "string" && description.trim() !== "";
    const hasUrl = typeof url === "string" && url.trim() !== "";
    if (!hasDescription && !hasUrl) {
      res.status(400).json({ error: "нужен description или url" });
      return;
    }
    let resolvedEnv =
      typeof env === "string" && env.trim() !== "" ? env.trim() : "dev";
    if (
      accountId !== undefined &&
      (typeof accountId !== "string" || accountId.trim() === "")
    ) {
      res.status(400).json({ error: "accountId должен быть непустой строкой" });
      return;
    }
    if (
      rawAssetIds !== undefined &&
      (!Array.isArray(rawAssetIds) ||
        rawAssetIds.length > 10 ||
        rawAssetIds.some((id) => typeof id !== "string" || id.trim() === ""))
    ) {
      res
        .status(400)
        .json({ error: "assetIds должен быть массивом из 1–10 непустых id" });
      return;
    }
    const assetIds =
      rawAssetIds === undefined
        ? []
        : [...new Set((rawAssetIds as string[]).map((id) => id.trim()))];
    if (
      fixtureMode !== undefined &&
      fixtureMode !== "auto" &&
      fixtureMode !== "ask"
    ) {
      res.status(400).json({ error: "fixtureMode должен быть auto или ask" });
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
    let browserInput: AgentBrowserSessionOpenInput | undefined;
    let agentAssets: AgentBrowserAsset[] = [];
    if (
      (deps.store as unknown as { projects?: unknown }).projects !== undefined
    ) {
      const project = await getActiveProjectDoc(deps.store);
      const requestedTargetId =
        typeof targetId === "string" && targetId.trim() !== ""
          ? targetId.trim()
          : undefined;
      const exactEnvTargets = project.targets.filter(
        (candidate) => candidate.env === resolvedEnv,
      );
      const target = requestedTargetId
        ? project.targets.find(
            (candidate) => candidate.id === requestedTargetId,
          )
        : exactEnvTargets.length === 1
          ? exactEnvTargets[0]
          : undefined;
      if (!target || !project._id) {
        res.status(400).json({
          error: requestedTargetId
            ? `У активного проекта нет выбранной цели ${requestedTargetId}`
            : exactEnvTargets.length > 1
              ? `Для ${resolvedEnv} несколько целей — передайте exact targetId`
              : `У активного проекта нет цели для окружения ${resolvedEnv}; fallback на activeTarget запрещён`,
        });
        return;
      }
      resolvedEnv = target.env;
      const riskClass = targetRiskClass(target);
      if (riskClass === "live" && safetyMode !== "confirmed") {
        res.status(409).json({
          error:
            `Цель «${target.name}» помечена live. ` +
            "Нужно явное подтверждение safetyMode=confirmed.",
        });
        return;
      }
      if (hasUrl) {
        try {
          const requested = new URL(url!.trim(), target.webUrl);
          const allowed = new Set([
            new URL(target.webUrl).origin,
            ...(target.allowedOrigins ?? []).map(
              (item) => new URL(item).origin,
            ),
          ]);
          if (
            !["http:", "https:"].includes(requested.protocol) ||
            !allowed.has(requested.origin)
          ) {
            throw new Error("outside selected target");
          }
        } catch {
          res.status(400).json({
            error: "url должен относиться к exact выбранной цели",
          });
          return;
        }
      }
      executionContext = {
        projectId: String(project._id),
        targetId: target.id,
        target: {
          id: target.id,
          name: target.name,
          env: target.env,
          webUrl: target.webUrl,
          riskClass,
          ...(target.allowedOrigins
            ? { allowedOrigins: [...target.allowedOrigins] }
            : {}),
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
        safetyMode: riskClass === "live" ? "confirmed" : "safe",
      };

      if (assetIds.length > 0) {
        if (!deps.testAssetsDir) {
          res
            .status(503)
            .json({ error: "библиотека тестовых данных не настроена" });
          return;
        }
        const assets = await deps.store.testAssets
          .find({
            id: { $in: assetIds },
            projectId: String(project._id),
            archived: false,
          })
          .toArray();
        const byId = new Map(assets.map((asset) => [asset.id, asset]));
        const missing = assetIds.filter(
          (assetId) =>
            !byId.has(assetId) ||
            !testAssetExists(deps.testAssetsDir!, byId.get(assetId)!),
        );
        if (missing.length > 0) {
          res.status(404).json({
            error: `Выбранные test-assets недоступны: ${missing.join(", ")}`,
          });
          return;
        }
        agentAssets = assetIds.map((assetId) => {
          const asset = byId.get(assetId)!;
          return {
            id: asset.id,
            fileName: asset.fileName,
            mimeType: asset.mimeType,
            bytes: asset.bytes,
            path: resolveAssetPath(deps.testAssetsDir!, asset.storageKey),
          };
        });
      }

      let storageStateJson: string | undefined;
      if (typeof accountId === "string" || accountRole !== undefined) {
        if (!deps.vault) {
          res.status(503).json({
            error: "vault недоступен для выбранной QA-сессии",
          });
          return;
        }
        storageStateJson =
          (await deps.vault.getSession(
            target.env,
            accountRole ?? "user",
            typeof accountId === "string" ? accountId.trim() : undefined,
            typeof sessionName === "string" ? sessionName : undefined,
            String(project._id),
          )) ?? undefined;
        if (!storageStateJson) {
          res.status(409).json({
            error:
              "Для exact выбранных target/account/session нет живого storageState",
          });
          return;
        }
      }
      browserInput = {
        sessionId,
        target: executionContext.target,
        ...(agentAssets.length > 0 ? { assets: agentAssets } : {}),
        ...(riskClass === "live" && safetyMode === "confirmed"
          ? { livePlanApproved: true }
          : {}),
        ...(storageStateJson ? { storageStateJson } : {}),
        ...(hasUrl ? { initialUrl: url!.trim() } : {}),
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
        ...(executionContext ? { projectId: executionContext.projectId } : {}),
        ...(executionContext ? { executionContext } : {}),
        ...(assetIds.length > 0 ? { assetIds } : {}),
        fixtureMode: fixtureMode ?? "auto",
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      res
        .status(500)
        .json({ error: `не удалось создать сессию: ${String(err)}` });
      return;
    }

    const runtime = runtimes.create(sessionId);
    const journal = new AgentSessionJournal(
      deps.store,
      sessionId,
      browserSessions,
      agentLive,
    );
    journals.set(sessionId, journal);
    agentLive.begin(sessionId);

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
        browserSessions,
        interactions,
        runtime,
        runtimeRegistry: runtimes,
        journal,
        live: agentLive,
        onClosed: () => journals.delete(sessionId),
        ...(browserInput ? { browserInput } : {}),
        ...(deps.dryRunTimeoutMs
          ? { dryRunTimeoutMs: deps.dryRunTimeoutMs }
          : {}),
        ...(deps.testAssetGenerator
          ? { testAssetGenerator: deps.testAssetGenerator }
          : {}),
        ...(deps.testAssetsDir ? { testAssetsDir: deps.testAssetsDir } : {}),
      },
      sessionId,
      {
        sessionId,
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
        ...(assetIds.length > 0
          ? {
              assetIds,
              assets: agentAssets.map((asset) => ({
                id: asset.id,
                fileName: asset.fileName,
                mimeType: asset.mimeType,
              })),
            }
          : {}),
        fixtureMode: fixtureMode ?? "auto",
      },
    );
  });

  async function scopedRuntime(sessionId: string): Promise<
    | {
        runtime: AgentSessionRuntime;
        journal: AgentSessionJournal;
        status: string;
      }
    | { error: "not_found" | "not_live" }
  > {
    const scopeFilter = await activeProjectListFilter(deps.store);
    const session = await deps.store.aiAgentSessions.findOne({
      sessionId,
      ...scopeFilter,
    });
    if (!session) return { error: "not_found" };
    const runtime = runtimes.get(sessionId);
    const journal = journals.get(sessionId);
    if (!runtime || !journal) return { error: "not_live" };
    return { runtime, journal, status: session.status };
  }

  r.post("/ai/agent/:sessionId/pause", async (req, res) => {
    const scoped = await scopedRuntime(req.params.sessionId);
    if ("error" in scoped) {
      res.status(scoped.error === "not_found" ? 404 : 409).json({
        error:
          scoped.error === "not_found"
            ? "session not found"
            : "сессия не активна в этом control-процессе",
      });
      return;
    }
    if (interactions.current(req.params.sessionId)) {
      res.status(409).json({
        error: "сессия уже ждёт ответ QA; используй respond или takeover",
      });
      return;
    }
    if (!scoped.runtime.pause()) {
      res.status(409).json({
        error: `нельзя поставить на паузу из состояния ${scoped.runtime.current()}`,
      });
      return;
    }
    await deps.store.aiAgentSessions.updateOne(
      { sessionId: req.params.sessionId },
      { $set: { status: "paused", updatedAt: new Date() } } as never,
    );
    await scoped.journal.lifecycle("paused", "paused");
    res.json({ ok: true, status: "paused" });
  });

  r.post("/ai/agent/:sessionId/resume", async (req, res) => {
    const scoped = await scopedRuntime(req.params.sessionId);
    if ("error" in scoped) {
      res.status(scoped.error === "not_found" ? 404 : 409).json({
        error:
          scoped.error === "not_found"
            ? "session not found"
            : "сессия не активна в этом control-процессе",
      });
      return;
    }
    if (!scoped.runtime.resume()) {
      res.status(409).json({
        error: `нельзя продолжить из состояния ${scoped.runtime.current()}`,
      });
      return;
    }
    await deps.store.aiAgentSessions.updateOne(
      { sessionId: req.params.sessionId },
      { $set: { status: "running", updatedAt: new Date() } } as never,
    );
    await scoped.journal.lifecycle("resumed", "running");
    res.json({ ok: true, status: "running" });
  });

  r.post("/ai/agent/:sessionId/takeover", async (req, res) => {
    const scoped = await scopedRuntime(req.params.sessionId);
    if ("error" in scoped) {
      res.status(scoped.error === "not_found" ? 404 : 409).json({
        error:
          scoped.error === "not_found"
            ? "session not found"
            : "сессия не активна в этом control-процессе",
      });
      return;
    }
    if (!scoped.runtime.takeover()) {
      res.status(409).json({
        error: `нельзя передать управление из состояния ${scoped.runtime.current()}`,
      });
      return;
    }
    interactions.respond(req.params.sessionId, { cancelled: true });
    await deps.store.aiAgentSessions.updateOne(
      { sessionId: req.params.sessionId },
      {
        $set: {
          status: "manual",
          updatedAt: new Date(),
          stopReason: "cancelled",
        },
        $unset: { pendingRequest: "" },
      } as never,
    );
    await scoped.journal.lifecycle("takeover", "manual");
    res.json({ ok: true, status: "manual" });
  });

  r.post("/ai/agent/:sessionId/stop", async (req, res) => {
    const scoped = await scopedRuntime(req.params.sessionId);
    if ("error" in scoped) {
      res.status(scoped.error === "not_found" ? 404 : 409).json({
        error:
          scoped.error === "not_found"
            ? "session not found"
            : "сессия не активна в этом control-процессе",
      });
      return;
    }
    const wasManual = scoped.runtime.current() === "manual";
    if (!scoped.runtime.stop()) {
      res.status(409).json({ error: "сессия уже остановлена" });
      return;
    }
    interactions.respond(req.params.sessionId, { cancelled: true });
    await deps.store.aiAgentSessions.updateOne(
      { sessionId: req.params.sessionId },
      {
        $set: {
          status: "stopped",
          updatedAt: new Date(),
          finishedAt: new Date(),
          stopReason: "cancelled",
        },
        $unset: { pendingRequest: "" },
      } as never,
    );
    await scoped.journal.lifecycle("stopped", "stopped");
    if (wasManual) {
      await browserSessions.close(req.params.sessionId).catch(() => {});
      agentLive.end(req.params.sessionId, "stopped");
      runtimes.delete(req.params.sessionId);
      journals.delete(req.params.sessionId);
    }
    res.json({ ok: true, status: "stopped" });
  });

  r.post("/ai/agent/:sessionId/input", async (req, res) => {
    const cmd = parseLiveInput(req.body);
    if (!cmd) {
      res.status(400).json({ error: "невалидная команда ввода" });
      return;
    }
    const scoped = await scopedRuntime(req.params.sessionId);
    if ("error" in scoped) {
      res.status(scoped.error === "not_found" ? 404 : 409).json({
        error:
          scoped.error === "not_found"
            ? "session not found"
            : "сессия не активна в этом control-процессе",
      });
      return;
    }
    if (
      scoped.runtime.current() !== "manual" &&
      scoped.runtime.current() !== "paused"
    ) {
      res
        .status(409)
        .json({ error: "ввод доступен только на паузе или после takeover" });
      return;
    }
    const browser = browserSessions.get(req.params.sessionId);
    if (!browser?.manualInput) {
      res.status(409).json({
        error: "ручное управление браузером недоступно для этой сессии",
      });
      return;
    }
    try {
      const evidence = await browser.manualInput(cmd);
      await scoped.journal.event({ type: "evidence", evidence });
      res.json({
        ok: true,
        evidence: {
          id: evidence.id,
          ts: evidence.ts,
          action: evidence.action,
          url: evidence.url,
          title: evidence.title,
          ...(evidence.screenshotId
            ? { screenshotId: evidence.screenshotId }
            : {}),
        },
      });
    } catch (error) {
      res.status(409).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  r.get("/ai/agent/:sessionId/live", async (req, res) => {
    const scopeFilter = await activeProjectListFilter(deps.store);
    const session = await deps.store.aiAgentSessions.findOne({
      sessionId: req.params.sessionId,
      ...scopeFilter,
    });
    if (!session) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    if (
      !["running", "paused", "manual", "approval_required"].includes(
        session.status,
      )
    ) {
      res.write(
        `event: end\ndata: ${JSON.stringify({ reason: `сессия уже в статусе ${session.status}` })}\n\n`,
      );
      res.end();
      return;
    }
    const subscribed = agentLive.subscribe(req.params.sessionId, res);
    if (subscribed !== "ok") {
      if (subscribed === "limit") {
        res.write(
          `event: end\ndata: ${JSON.stringify({ error: "слишком много подписчиков" })}\n\n`,
        );
        res.end();
      }
      return;
    }
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(heartbeat);
        agentLive.unsubscribe(req.params.sessionId, res);
      }
    }, 15_000);
    res.on("error", () => {
      clearInterval(heartbeat);
      agentLive.unsubscribe(req.params.sessionId, res);
    });
    req.on("close", () => {
      clearInterval(heartbeat);
      agentLive.unsubscribe(req.params.sessionId, res);
    });
  });

  r.post("/ai/agent/:sessionId/respond", async (req, res) => {
    const { sessionId } = req.params;
    const scopeFilter = await activeProjectListFilter(deps.store);
    const session = await deps.store.aiAgentSessions.findOne({
      sessionId,
      ...scopeFilter,
    });
    if (!session) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const pending = interactions.current(sessionId);
    if (!pending) {
      res.status(409).json({
        error:
          "У сессии нет живого pending request (возможно, control был перезапущен)",
      });
      return;
    }
    const body = req.body as {
      requestId?: string;
      approved?: boolean;
      message?: string;
    };
    const requestId =
      pending.kind === "approval"
        ? pending.request.requestId
        : pending.requestId;
    if (typeof body.requestId !== "string" || body.requestId !== requestId) {
      res
        .status(409)
        .json({ error: "requestId не совпадает с текущей паузой" });
      return;
    }
    if (pending.kind === "approval") {
      if (typeof body.approved !== "boolean") {
        res.status(400).json({
          error: "Для approval_required нужно approved=true|false",
        });
        return;
      }
      interactions.respond(sessionId, {
        approved: body.approved,
        ...(typeof body.message === "string"
          ? { message: body.message.trim() }
          : {}),
      });
    } else {
      const message =
        typeof body.message === "string" ? body.message.trim() : "";
      if (message === "") {
        res.status(400).json({ error: "Для paused нужен непустой message" });
        return;
      }
      interactions.respond(sessionId, { message });
    }
    res.json({ ok: true, status: "running" });
  });

  r.get("/ai/agent/:sessionId/evidence/:screenshotId", async (req, res) => {
    const { sessionId, screenshotId } = req.params;
    const scopeFilter = await activeProjectListFilter(deps.store);
    const session = await deps.store.aiAgentSessions.findOne({
      sessionId,
      ...scopeFilter,
    });
    if (!session) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const screenshot = browserSessions.getScreenshot(sessionId, screenshotId);
    if (!screenshot) {
      res.status(404).json({
        error:
          "evidence screenshot not found (it may have expired after 30 minutes)",
      });
      return;
    }
    res.setHeader("Content-Type", screenshot.contentType);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(screenshot.body);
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

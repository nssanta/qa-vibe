import { Router } from "express";
import { ObjectId } from "mongodb";
import cron from "node-cron";
import { z } from "zod";
import {
  MANAGED_PLATFORMS_ERROR,
  managedPlatformsError,
} from "../../runner/managedPlatforms.js";
import type { Store } from "../../store/mongo.js";
import type {
  ExecutionContext,
  ProjectDoc,
  ScheduleDoc,
} from "../../store/types.js";
import type { ScheduleManager } from "../../schedules/manager.js";
import {
  activeProjectListFilter,
  getActiveProjectDoc,
  snapshotTarget,
} from "../../store/projects.js";
import { findBrowserProfileByName } from "../../store/browserProfiles.js";
import {
  browserProfileToState,
  mergeBrowserState,
} from "../../runner/browserProfile.js";

const BrowserStateSchema = z
  .object({
    clearCookies: z.boolean().optional(),
    clearCache: z.boolean().optional(),
    userAgent: z.string().optional(),
    locale: z.string().optional(),
    timezone: z.string().optional(),
    viewport: z
      .string()
      .regex(/^[1-9]\d*x[1-9]\d*$/)
      .optional(),
    network: z
      .union([
        z.enum(["offline", "slow-3g", "fast-3g"]),
        z
          .object({
            downloadKbps: z.number().finite().nonnegative(),
            uploadKbps: z.number().finite().nonnegative(),
            latencyMs: z.number().finite().nonnegative(),
          })
          .strict(),
      ])
      .optional(),
    engine: z.enum(["chromium", "firefox", "webkit"]).optional(),
    channel: z.string().optional(),
    device: z.string().optional(),
  })
  .strict();

const ScheduleInputSchema = z
  .object({
    name: z.string().trim().min(1),
    cron: z
      .string()
      .trim()
      .refine((value) => cron.validate(value), "невалидный cron"),
    env: z.string().trim().min(1),
    platforms: z
      .unknown()
      .refine((value) => !managedPlatformsError(value), MANAGED_PLATFORMS_ERROR)
      .transform(() => "")
      .optional(),
    suite: z.string().trim().optional(),
    scenarios: z.array(z.string().trim().min(1)).optional(),
    accountId: z.string().trim().optional(),
    accountRole: z.enum(["user", "admin"]).optional(),
    sessionName: z.string().optional(),
    browserProfile: z.string().trim().optional(),
    browserState: BrowserStateSchema.optional(),
    targetId: z.string().trim().min(1).optional(),
    safetyMode: z.enum(["safe", "confirmed"]).optional(),
    enabled: z.boolean().default(true),
    webhookUrl: z
      .string()
      .trim()
      .refine((value) => {
        if (!value) return true;
        try {
          const url = new URL(value);
          return (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password
          );
        } catch {
          return false;
        }
      }, "webhookUrl должен быть HTTP(S) URL без credentials")
      .optional(),
  })
  .refine((input) => input.suite || input.scenarios?.length, {
    message: "нужен suite или непустой список scenarios",
  });

type ScheduleInput = z.infer<typeof ScheduleInputSchema>;
class ScheduleValidationError extends Error {}

/** Resolve one exact target; never fall back to another environment or first match. */
function scheduleContext(
  project: ProjectDoc,
  input: ScheduleInput,
  previous?: ExecutionContext,
): ExecutionContext {
  const targetId =
    input.targetId ??
    (previous?.target.env === input.env ? previous.targetId : undefined);
  const candidates = project.targets.filter(
    (target) => target.env === input.env,
  );
  const target = targetId
    ? candidates.find((target) => target.id === targetId)
    : candidates.length === 1
      ? candidates[0]
      : undefined;
  if (!project._id || !target) {
    throw new ScheduleValidationError(
      candidates.length > 1 && !targetId
        ? `Для ${input.env} несколько целей: передайте точный targetId`
        : `У активного проекта нет выбранной цели для окружения ${input.env}`,
    );
  }
  const snapshot = snapshotTarget(target);
  // An existing approval cannot silently authorize a different target URL,
  // account, pack, or test selection. The route controls when it is reusable.
  const sameTarget =
    previous &&
    previous.projectId === String(project._id) &&
    JSON.stringify(previous.target) === JSON.stringify(snapshot);
  const safetyMode =
    input.safetyMode ?? (sameTarget ? previous.safetyMode : "safe");
  if (
    input.enabled &&
    snapshot.riskClass === "live" &&
    safetyMode !== "confirmed"
  ) {
    throw new ScheduleValidationError(
      `Живая цель ${target.name} требует явного safetyMode=confirmed`,
    );
  }
  return {
    projectId: String(project._id),
    targetId: target.id,
    target: snapshot,
    packRefs: project.packRefs?.length
      ? project.packRefs.map((ref) => ({ ...ref }))
      : [{ id: "generic-web", version: "1" }],
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.accountRole ? { accountRole: input.accountRole } : {}),
    ...(input.sessionName !== undefined
      ? { sessionName: input.sessionName }
      : {}),
    ...(input.browserProfile ? { browserProfile: input.browserProfile } : {}),
    safetyMode,
  };
}

/** CRUD schedules; capture immutable execution identity at write time. */
export function schedulesRouter(deps: {
  store: Store;
  scheduleManager?: ScheduleManager;
}): Router {
  const r = Router();

  async function capture(input: ScheduleInput, existing?: ScheduleDoc) {
    let executionContext = existing?.executionContext;
    if (deps.store.projects && deps.store.settings) {
      const project = await getActiveProjectDoc(deps.store);
      const unchangedSelection =
        existing &&
        existing.cron === input.cron &&
        existing.env === input.env &&
        (input.targetId === undefined ||
          input.targetId === executionContext?.targetId) &&
        (existing.suite ?? "") === (input.suite ?? "") &&
        JSON.stringify(existing.scenarios ?? []) ===
          JSON.stringify(input.scenarios ?? []) &&
        (existing.accountId ?? "") === (input.accountId ?? "") &&
        existing.accountRole === input.accountRole &&
        (existing.sessionName ?? "") === (input.sessionName ?? "") &&
        (existing.browserProfile ?? "") === (input.browserProfile ?? "") &&
        JSON.stringify(existing.browserState ?? {}) ===
          JSON.stringify(input.browserState ?? {});
      // A pure pause must work even after target removal, but edits made while
      // disabled must not carry an old live approval into a later resume.
      const onlyPausing =
        unchangedSelection && !input.enabled && input.safetyMode === undefined;
      if (!onlyPausing) {
        const samePacks =
          JSON.stringify(executionContext?.packRefs) ===
          JSON.stringify(
            project.packRefs?.length
              ? project.packRefs
              : [{ id: "generic-web", version: "1" }],
          );
        executionContext = scheduleContext(
          project,
          input,
          executionContext && (!unchangedSelection || !samePacks)
            ? { ...executionContext, safetyMode: "safe" }
            : executionContext,
        );
      }
    }
    let browserState = input.browserState;
    const preserveBrowserSnapshot =
      existing &&
      existing.browserProfile === input.browserProfile &&
      JSON.stringify(existing.browserState ?? {}) ===
        JSON.stringify(input.browserState ?? {});
    if (
      !preserveBrowserSnapshot &&
      input.browserProfile &&
      deps.store.browserProfiles
    ) {
      const profile = await findBrowserProfileByName(
        deps.store,
        input.browserProfile,
      );
      if (profile)
        browserState = mergeBrowserState(
          browserProfileToState(profile),
          browserState,
        );
    }
    const { targetId: _targetId, safetyMode: _safetyMode, ...fields } = input;
    return {
      ...fields,
      ...(browserState ? { browserState } : {}),
      ...(executionContext
        ? { projectId: executionContext.projectId, executionContext }
        : {}),
    };
  }

  r.get("/schedules", async (_req, res) => {
    const scope = await activeProjectListFilter(deps.store);
    const schedules = await deps.store.schedules
      .find(scope)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ schedules });
  });

  r.post("/schedules", async (req, res) => {
    const parsed = ScheduleInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; "),
      });
      return;
    }
    let fields: Awaited<ReturnType<typeof capture>>;
    try {
      fields = await capture(parsed.data);
    } catch (error) {
      // Target/safety errors are user-correctable; database errors propagate.
      if (!(error instanceof ScheduleValidationError)) throw error;
      res.status(400).json({ error: error.message });
      return;
    }
    const now = new Date();
    const doc: ScheduleDoc = { ...fields, createdAt: now, updatedAt: now };
    const result = await deps.store.schedules.insertOne(doc);
    doc._id = result.insertedId;
    deps.scheduleManager?.register(doc);
    res.status(201).json({ schedule: doc });
  });

  r.put("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const scope = await activeProjectListFilter(deps.store);
    const existing = await deps.store.schedules.findOne({ _id, ...scope });
    if (!existing) {
      res.status(404).json({ error: "schedule not found" });
      return;
    }
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "ожидается объект расписания" });
      return;
    }
    const merged = { ...existing, ...req.body };
    // Stored browserState is the resolved snapshot, not the caller's original
    // overrides. A different named profile must not inherit that old snapshot.
    if (
      Object.hasOwn(req.body, "browserProfile") &&
      req.body.browserProfile !== existing.browserProfile &&
      !Object.hasOwn(req.body, "browserState")
    ) {
      delete merged.browserState;
    }
    const parsed = ScheduleInputSchema.safeParse(merged);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; "),
      });
      return;
    }
    let fields: Awaited<ReturnType<typeof capture>>;
    try {
      fields = await capture(parsed.data, existing);
    } catch (error) {
      if (!(error instanceof ScheduleValidationError)) throw error;
      res.status(400).json({ error: error.message });
      return;
    }
    await deps.store.schedules.updateOne(
      { _id, ...scope },
      {
        $set: { ...fields, updatedAt: new Date() },
        ...(fields.browserState === undefined &&
        existing.browserState !== undefined
          ? { $unset: { browserState: "" } }
          : {}),
      },
    );
    const updated = await deps.store.schedules.findOne({ _id, ...scope });
    if (updated) deps.scheduleManager?.register(updated);
    res.json({ schedule: updated });
  });

  r.delete("/schedules/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const scope = await activeProjectListFilter(deps.store);
    const result = await deps.store.schedules.deleteOne({ _id, ...scope });
    if (result.deletedCount > 0) deps.scheduleManager?.unregister(String(_id));
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  return r;
}

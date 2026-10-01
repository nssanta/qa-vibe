import { Router } from "express";
import { ObjectId } from "mongodb";
import type { Store } from "../../store/mongo.js";
import type { VaultAuthMethod, VaultRole } from "../../store/types.js";
import { parseLiveInput } from "../../live/hub.js";
import {
  getActiveProjectAndTarget,
  getActiveProjectDoc,
} from "../../store/projects.js";
import type { Vault } from "../../vault/vault.js";
import {
  BrowserSessionCaptureRegistry,
  type BrowserSessionCaptureRegistryLike,
} from "../../vault/browserSessionCapture.js";

const VAULT_ROLES: readonly VaultRole[] = ["user", "admin"];
const AUTH_METHODS: readonly VaultAuthMethod[] = [
  "password",
  "otp",
  "paste-token",
  "oauth",
  "guest",
];

function storageStateDomains(storageState: unknown): string[] {
  if (typeof storageState !== "object" || storageState === null) return [];
  const raw = (storageState as { cookies?: unknown }).cookies;
  if (!Array.isArray(raw)) return [];
  const domains = new Set<string>();
  for (const cookie of raw) {
    if (typeof cookie !== "object" || cookie === null) continue;
    const domain = (cookie as { domain?: unknown }).domain;
    if (typeof domain === "string" && domain !== "") {
      domains.add(domain.replace(/^\./, ""));
    }
  }
  return [...domains];
}

function hasUsableStorageState(storageState: unknown): boolean {
  if (typeof storageState !== "object" || storageState === null) return false;
  const state = storageState as {
    cookies?: unknown;
    origins?: Array<{ localStorage?: unknown; indexedDB?: unknown }>;
  };
  return (
    (Array.isArray(state.cookies) && state.cookies.length > 0) ||
    (Array.isArray(state.origins) &&
      state.origins.some(
        (origin) =>
          (Array.isArray(origin?.localStorage) &&
            origin.localStorage.length > 0) ||
          (Array.isArray(origin?.indexedDB) && origin.indexedDB.length > 0),
      ))
  );
}

/**
 * Доп. ручки vault, отсутствующие в основном api.ts.
 *
 * Основной CRUD (list/upsert аккаунтов, list/save/delete сессий) уже есть в
 * api.ts — здесь: пометка сессии невалидной (протухла), удаление аккаунта и
 * копирование аккаунта (+ его сессий) в ДРУГОЙ проект (задача #18
 * copy-to-project, см. Vault.copyAccountToProject).
 *
 * @param deps vault + store (для проверки существования целевого проекта copy).
 * @returns Router.
 */
export function accountsRouter(deps: {
  vault: Vault;
  store: Store;
  /** Process-local by design: capture frames and raw browser state never enter Mongo. */
  sessionCaptures?: BrowserSessionCaptureRegistryLike;
}): Router {
  const r = Router();
  const sessionCaptures =
    deps.sessionCaptures ?? new BrowserSessionCaptureRegistry();

  async function scopedCapture(id: string) {
    const identity = sessionCaptures.identity(id);
    if (!identity) return undefined;
    const project = await getActiveProjectDoc(deps.store);
    if (identity.projectId !== String(project._id)) return undefined;
    const capture = sessionCaptures.get(id);
    return capture ? { capture, identity } : undefined;
  }

  // ── Managed browser session capture ──────────────────────────────────────
  // A capture is a fresh temporary Playwright context. It starts only at an
  // exact active-project target and receives no Chrome/Yandex profile, cookie
  // or storageState. The only persistent step is explicit POST .../save.
  r.post("/vault/session-captures", async (req, res) => {
    const body = req.body as {
      env?: string;
      role?: string;
      email?: string;
      targetId?: string;
    };
    const env = typeof body.env === "string" ? body.env.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (
      !env ||
      !email ||
      !body.targetId ||
      !VAULT_ROLES.includes(body.role as VaultRole)
    ) {
      res
        .status(400)
        .json({ error: "env, role, email и targetId обязательны" });
      return;
    }
    if (!deps.vault.readiness().encrypted) {
      // A hand-captured OAuth/cookie session is never allowed to fall back to
      // the local plaintext Vault mode, even though older manual imports keep
      // their backwards-compatible local-dev behavior.
      res.status(503).json({
        error:
          "для входа через браузер настрой QA_VAULT_KEY: сессия должна храниться зашифрованно",
      });
      return;
    }
    const { project } = await getActiveProjectAndTarget(deps.store);
    const target = (project.targets ?? []).find(
      (item) => item.id === body.targetId,
    );
    if (!target) {
      res.status(404).json({ error: "цель не найдена в активном проекте" });
      return;
    }
    if (target.env !== env) {
      res.status(400).json({
        error: "окружение QA-аккаунта не совпадает с выбранной целью",
      });
      return;
    }
    try {
      const url = new URL(target.webUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error();
    } catch {
      res.status(400).json({ error: "у выбранной цели некорректный webUrl" });
      return;
    }
    try {
      const capture = await sessionCaptures.start({
        projectId: String(project._id),
        target: {
          id: target.id,
          name: target.name,
          env: target.env,
          webUrl: target.webUrl,
        },
        account: { env, role: body.role as VaultRole, email },
      });
      res.status(201).json({ capture });
    } catch {
      // Keep Playwright/browser internals, potentially including a URL, out of
      // response logs. A new capture can safely be tried again.
      res.status(502).json({ error: "не удалось открыть временный браузер" });
    }
  });

  r.get("/vault/session-captures/:id", async (req, res) => {
    const owned = await scopedCapture(req.params.id);
    if (!owned) {
      res.status(404).json({ error: "capture not found" });
      return;
    }
    res.json({ capture: owned.capture });
  });

  r.get("/vault/session-captures/:id/frame", async (req, res) => {
    if (!(await scopedCapture(req.params.id))) {
      res.status(404).json({ error: "capture not found" });
      return;
    }
    const frame = await sessionCaptures.frame(req.params.id);
    if (!frame) {
      res.status(404).json({ error: "capture frame not found" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", frame.contentType);
    res.send(frame.body);
  });

  r.post("/vault/session-captures/:id/input", async (req, res) => {
    if (!(await scopedCapture(req.params.id))) {
      res.status(404).json({ error: "capture not found" });
      return;
    }
    const input = parseLiveInput(req.body);
    if (!input) {
      res.status(400).json({ error: "некорректная команда браузера" });
      return;
    }
    try {
      const capture = await sessionCaptures.input(req.params.id, input);
      res.json({ capture });
    } catch {
      res
        .status(409)
        .json({ error: "временный браузер уже закрыт или недоступен" });
    }
  });

  r.post("/vault/session-captures/:id/save", async (req, res) => {
    const owned = await scopedCapture(req.params.id);
    if (!owned) {
      res.status(404).json({ error: "capture not found" });
      return;
    }
    const body = req.body as {
      confirmed?: unknown;
      name?: unknown;
      label?: unknown;
      service?: unknown;
      authMethod?: unknown;
    };
    if (body.confirmed !== true) {
      res
        .status(400)
        .json({ error: "сохранение должно быть явно подтверждено QA" });
      return;
    }
    if (!sessionCaptures.beginSave(req.params.id)) {
      res
        .status(409)
        .json({ error: "временный браузер уже закрыт, занят или сохраняется" });
      return;
    }
    let storageState: unknown;
    try {
      storageState = await sessionCaptures.takeStorageState(req.params.id);
    } catch {
      sessionCaptures.releaseSave(req.params.id);
      res
        .status(502)
        .json({ error: "не удалось прочитать временную QA-сессию" });
      return;
    }
    if (!hasUsableStorageState(storageState)) {
      sessionCaptures.releaseSave(req.params.id);
      res.status(409).json({
        error:
          "в сессии пока нет cookie, localStorage или IndexedDB — закончи вход и попробуй снова",
      });
      return;
    }
    const authMethod =
      typeof body.authMethod === "string" &&
      AUTH_METHODS.includes(body.authMethod as VaultAuthMethod)
        ? (body.authMethod as VaultAuthMethod)
        : undefined;
    const identity = owned.identity;
    try {
      const sessionId = await deps.vault.saveSession(
        identity.env,
        identity.role,
        identity.email,
        JSON.stringify(storageState),
        {
          ...(typeof body.name === "string" && body.name.trim() !== ""
            ? { name: body.name.trim() }
            : {}),
          ...(typeof body.label === "string" && body.label.trim() !== ""
            ? { label: body.label.trim() }
            : {}),
          ...(typeof body.service === "string" && body.service.trim() !== ""
            ? { service: body.service.trim() }
            : {}),
          ...(authMethod ? { authMethod } : {}),
          domains: storageStateDomains(storageState),
          projectId: identity.projectId,
        },
      );
      const saved = await sessionCaptures.markSaved(req.params.id, sessionId);
      if (!saved) throw new Error("capture save state changed");
      res.status(201).json({ capture: saved, sessionId });
    } catch {
      sessionCaptures.releaseSave(req.params.id);
      res
        .status(502)
        .json({ error: "не удалось зашифрованно сохранить QA-сессию" });
    }
  });

  r.delete("/vault/session-captures/:id", async (req, res) => {
    const owned = await scopedCapture(req.params.id);
    if (!owned) {
      res.status(404).json({ error: "capture not found" });
      return;
    }
    if (owned.capture.status === "saving") {
      res.status(409).json({ error: "capture is saving" });
      return;
    }
    const ok = await sessionCaptures.cancel(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Пометить сессию невалидной (протухла) — раннер её больше не выберет.
  r.patch("/vault/sessions/:id/invalidate", async (req, res) => {
    const ok = await deps.vault.markSessionInvalid(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Удалить аккаунт по env+role+email (тело запроса). Основной CRUD аккаунтов
  // (GET/PUT /vault/accounts) — в api.ts; здесь только удаление, которого там нет.
  r.delete("/vault/accounts", async (req, res) => {
    const { env, role, email } = req.body as {
      env?: string;
      role?: string;
      email?: string;
    };
    if (!env || !email || (role !== "user" && role !== "admin")) {
      res
        .status(400)
        .json({ error: "env, email и role (user|admin) обязательны" });
      return;
    }
    const ok = await deps.vault.deleteAccount(env, role, email);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Копирование аккаунта (+ его сессий) в ДРУГОЙ проект — «поделиться без
  // общего пула» (решение владельца, задача #18 copy-to-project): проекты
  // изолированы (свой набор аккаунтов на целевой стенд), но явное копирование
  // между ними разрешено отдельным действием.
  r.post("/vault/accounts/:id/copy", async (req, res) => {
    const { toProjectId } = req.body as { toProjectId?: string };
    if (!toProjectId || !ObjectId.isValid(toProjectId)) {
      res
        .status(400)
        .json({ error: "toProjectId обязателен и должен быть валидным id" });
      return;
    }
    const targetProject = await deps.store.projects.findOne({
      _id: new ObjectId(toProjectId),
    });
    if (!targetProject) {
      res.status(404).json({ error: "целевой проект не найден" });
      return;
    }
    const result = await deps.vault.copyAccountToProject(
      req.params.id,
      toProjectId,
    );
    if (!result.ok) {
      res
        .status(result.error === "conflict" ? 409 : 404)
        .json({ error: result.error });
      return;
    }
    res.status(201).json({
      accountId: result.accountId,
      copiedSessions: result.copiedSessions,
    });
  });

  return r;
}

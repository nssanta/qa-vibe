import { Router } from "express";
import { ObjectId } from "mongodb";
import { resolveTestPack } from "@qa/catalog";
import type { Store } from "../../store/mongo.js";
import type { ProjectDoc, TargetProfile } from "../../store/types.js";
import {
  ensureDefaultProject,
  getActiveProjectAndTarget,
  newTargetId,
  targetRiskClass,
} from "../../store/projects.js";
import { validateLogSourceConfig } from "../../observability/validateLogSourceConfig.js";
import type { Vault } from "../../vault/vault.js";

/**
 * Редактирует конфиг источника логов ОДНОЙ цели для КЛИЕНТСКОГО ответа
 * (SECURITY-фикс: `logSource.password` раньше уходил в открытом виде на
 * каждый GET/PUT проекта). Пароль убирается, вместо него — `passwordSet`
 * (пароль сохранён, но не показывается) — по нему UI понимает, что поле
 * непусто, без необходимости показывать/перевводить сам пароль.
 * Null/undefined-толерантно (удобно вызывать на `target: TargetProfile | null`).
 *
 * ВАЖНО: применять ТОЛЬКО к HTTP-ответам ЭТОГО роутера. В Mongo новый пароль
 * хранится только как `passwordEnc`; для legacy-документов временно возможен
 * `password`. Оба поля удаляются из ответа. Расшифровка происходит лишь в
 * памяти ровно перед запросом к Grafana/Loki.
 */
export function redactTarget(
  t: TargetProfile | null | undefined,
): TargetProfile | null | undefined {
  if (t == null) return t;
  t = { ...t, riskClass: targetRiskClass(t) };
  if (
    t.logSource?.password === undefined &&
    t.logSource?.passwordEnc === undefined
  )
    return t;
  const {
    password,
    passwordEnc,
    passwordSet: _passwordSet,
    ...restLogSource
  } = t.logSource;
  return {
    ...t,
    logSource: {
      ...restLogSource,
      passwordSet:
        passwordEnc !== undefined ||
        (password !== undefined && password !== ""),
    },
  };
}

/**
 * Редактирует пароли log-source ВСЕХ целей проекта для клиентского ответа
 * (см. {@link redactTarget}). Null/undefined-толерантно.
 */
export function redactProject(
  p: ProjectDoc | null | undefined,
): ProjectDoc | null | undefined {
  if (p == null) return p;
  return {
    ...p,
    targets: (p.targets ?? []).map((t) => redactTarget(t) as TargetProfile),
  };
}

/** Validate a complete explicit replacement without altering saved run snapshots. */
function validateProjectPackRefs(
  value: unknown,
): Array<{ id: string; version: string }> {
  if (!Array.isArray(value) || value.length > 32) {
    throw new Error("packRefs must be an array of at most 32 exact references");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("each pack reference requires an exact id and version");
    }
    const ref = item as Record<string, unknown>;
    if (
      Object.keys(ref).some((key) => key !== "id" && key !== "version") ||
      typeof ref.id !== "string" ||
      ref.id.length === 0 ||
      ref.id.length > 80 ||
      ref.id !== ref.id.trim() ||
      typeof ref.version !== "string" ||
      ref.version.length === 0 ||
      ref.version.length > 128 ||
      ref.version !== ref.version.trim()
    ) {
      throw new Error("each pack reference requires an exact id and version");
    }
    if (seen.has(ref.id)) throw new Error("duplicate pack ids are not allowed");
    seen.add(ref.id);
    // Explicit versions only: resolving a current/default version is not a
    // valid substitute for the revision the operator chose.
    try {
      resolveTestPack({ id: ref.id, version: ref.version });
    } catch {
      throw new Error("packRefs contains an unavailable pack or version");
    }
    return { id: ref.id, version: ref.version };
  });
}

/**
 * CRUD «Проектов» + профилей целей (мульти-проектный фундамент — платформа
 * не привязана к конкретному приложению). Проект держит НЕСКОЛЬКО {@link TargetProfile}
 * (адреса стенда), одна из которых активна; активный ПРОЕКТ — синглтон-
 * настройка (см. store/projects.ts).
 *
 * Нейтральный дефолтный проект сеется автоматически при первом обращении
 * (см. ensureDefaultProject) — этот роутер его не создаёт напрямую, только
 * гарантирует сид перед своими операциями (список/создание).
 *
 * @param deps store.
 * @returns Router с ручками /projects*.
 */
export function projectsRouter(deps: {
  store: Store;
  /** Required in the application; optional only for legacy isolated route tests. */
  vault?: Pick<Vault, "sealOpaqueSecret" | "openOpaqueSecret">;
}): Router {
  const r = Router();

  // ── Активный проект (+ активная цель) ───────────────────────────────────
  r.get("/projects/active", async (_req, res) => {
    const { project, target } = await getActiveProjectAndTarget(deps.store);
    res.json({ project: redactProject(project), target: redactTarget(target) });
  });

  // ── CRUD проектов ────────────────────────────────────────────────────────
  r.get("/projects", async (_req, res) => {
    await ensureDefaultProject(deps.store);
    const projects = await deps.store.projects
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ projects: projects.map((p) => redactProject(p)) });
  });

  r.post("/projects", async (req, res) => {
    const { name, note } = req.body as { name?: string; note?: string };
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      res.status(400).json({ error: "name обязателен" });
      return;
    }
    // Гарантируем базовый сид (дефолтный проект) ДО создания дополнительного —
    // так активная настройка всегда указывает на что-то валидное.
    await ensureDefaultProject(deps.store);
    const doc: ProjectDoc = {
      name: trimmed,
      ...(note ? { note } : {}),
      createdAt: new Date(),
      targets: [],
      packRefs: [{ id: "generic-web", version: "1" }],
    };
    const result = await deps.store.projects.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ project: redactProject(doc) });
  });

  r.put("/projects/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.projects.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const { name, note, packRefs } = req.body as {
      name?: string;
      note?: string;
      packRefs?: unknown;
    };
    const update: Record<string, unknown> = {};
    if (name !== undefined) {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed) {
        res.status(400).json({ error: "name не может быть пустым" });
        return;
      }
      update.name = trimmed;
    }
    if (note !== undefined) update.note = note;
    if (packRefs !== undefined) {
      try {
        update.packRefs = validateProjectPackRefs(packRefs);
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : "invalid packRefs",
        });
        return;
      }
    }
    if (Object.keys(update).length > 0) {
      await deps.store.projects.updateOne({ _id }, { $set: update });
    }
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: redactProject(updated) });
  });

  r.delete("/projects/:id", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const existing = await deps.store.projects.findOne({ _id });
    if (!existing) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    if (existing.isDefault) {
      res.status(409).json({ error: "нельзя удалить дефолтный проект" });
      return;
    }
    const total = await deps.store.projects.find().toArray();
    if (total.length <= 1) {
      res.status(409).json({ error: "нельзя удалить последний проект" });
      return;
    }
    await deps.store.projects.deleteOne({ _id });
    // Удаляемый проект был активным — переключаемся на дефолтный, чтобы
    // активная настройка не указывала в никуда.
    const activeSetting = await deps.store.settings.findOne({ _id: "active" });
    if (activeSetting?.projectId === String(_id)) {
      const def = await ensureDefaultProject(deps.store);
      await deps.store.settings.updateOne(
        { _id: "active" },
        { $set: { projectId: String(def._id) } },
        { upsert: true },
      );
    }
    res.json({ ok: true });
  });

  r.post("/projects/:id/activate", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    await deps.store.settings.updateOne(
      { _id: "active" },
      { $set: { projectId: String(_id) } },
      { upsert: true },
    );
    res.json({ ok: true, project: redactProject(project) });
  });

  // ── Профили целей проекта ────────────────────────────────────────────────
  r.post("/projects/:id/targets", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const body = req.body as Partial<TargetProfile> & { id?: string };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const env = typeof body.env === "string" ? body.env.trim() : "";
    const webUrl = typeof body.webUrl === "string" ? body.webUrl.trim() : "";
    const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : "";
    if (!name || !env || !webUrl) {
      res.status(400).json({ error: "name, env и webUrl обязательны" });
      return;
    }
    let webOrigin: string;
    try {
      const parsed = new URL(webUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
      webOrigin = parsed.origin;
    } catch {
      res.status(400).json({ error: "webUrl должен быть HTTP(S) URL" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    // Body с `id` существующей цели ⇒ обновление на месте; иначе — новая цель.
    const existingIdx =
      typeof body.id === "string" && body.id !== ""
        ? targets.findIndex((t) => t.id === body.id)
        : -1;
    if (typeof body.id === "string" && body.id !== "" && existingIdx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    if (
      body.riskClass !== undefined &&
      body.riskClass !== "live" &&
      body.riskClass !== "safe"
    ) {
      res.status(400).json({ error: "riskClass должен быть safe или live" });
      return;
    }
    const riskClass =
      body.riskClass ??
      (existingIdx >= 0
        ? targetRiskClass(targets[existingIdx]!)
        : targetRiskClass({ env }));
    if (
      body.allowedOrigins !== undefined &&
      !Array.isArray(body.allowedOrigins)
    ) {
      res
        .status(400)
        .json({ error: "allowedOrigins должен быть массивом HTTP(S) origins" });
      return;
    }
    const requestedOrigins =
      body.allowedOrigins ??
      (existingIdx >= 0 ? (targets[existingIdx]!.allowedOrigins ?? []) : []);
    const allowedOrigins: string[] = [];
    try {
      for (const value of requestedOrigins) {
        if (typeof value !== "string") throw new Error();
        const parsed = new URL(value);
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
        if (
          parsed.origin !== webOrigin &&
          !allowedOrigins.includes(parsed.origin)
        )
          allowedOrigins.push(parsed.origin);
      }
    } catch {
      res.status(400).json({
        error: "allowedOrigins должен содержать только HTTP(S) origins",
      });
      return;
    }
    const target: TargetProfile = {
      id: existingIdx >= 0 ? targets[existingIdx]!.id : newTargetId(),
      name,
      env,
      webUrl,
      riskClass,
      ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      ...(apiUrl ? { apiUrl } : {}),
      ...(body.adminUrl ? { adminUrl: body.adminUrl } : {}),
      ...(body.sessionCookieName
        ? { sessionCookieName: body.sessionCookieName }
        : {}),
      ...(body.sessionCookieDomain
        ? { sessionCookieDomain: body.sessionCookieDomain }
        : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.endpoints ? { endpoints: body.endpoints } : {}),
      ...(existingIdx >= 0 && targets[existingIdx]?.logSource
        ? { logSource: targets[existingIdx]!.logSource }
        : {}),
    };
    if (existingIdx >= 0) targets[existingIdx] = target;
    else targets.push(target);
    const update: Record<string, unknown> = { targets };
    // Первая цель проекта становится активной автоматически — иначе
    // резолверу (probe/раннер) нечего выбирать.
    if (!project.activeTargetId && targets.length === 1) {
      update.activeTargetId = target.id;
    }
    await deps.store.projects.updateOne({ _id }, { $set: update });
    const updated = await deps.store.projects.findOne({ _id });
    res
      .status(existingIdx >= 0 ? 200 : 201)
      .json({ project: redactProject(updated), target: redactTarget(target) });
  });

  r.delete("/projects/:id/targets/:targetId", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const before = project.targets ?? [];
    const targets = before.filter((t) => t.id !== req.params.targetId);
    if (targets.length === before.length) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const update: Record<string, unknown> = { targets };
    if (project.activeTargetId === req.params.targetId) {
      // Активная цель удалена — переключаемся на первую оставшуюся (если
      // есть), иначе целей у проекта больше нет.
      update.activeTargetId = targets[0]?.id ?? "";
    }
    await deps.store.projects.updateOne({ _id }, { $set: update });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: redactProject(updated) });
  });

  // ── Log-source конфиг цели (задача #42, см. observability/*) ────────────
  // Отдельная ручка, а не поле в общем POST /targets: конфиг источника логов
  // редактируется независимо от адресов стенда (свой владелец фичи/момент
  // правки), и провалидировать его нужно ПО ПРОВАЙДЕРУ (см.
  // validateLogSourceConfig) — общий upsert выше этого не делает.
  r.put("/projects/:id/targets/:targetId/log-source", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    const idx = targets.findIndex((t) => t.id === req.params.targetId);
    if (idx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    // Клиент никогда не видит сохранённый пароль в открытом виде (см.
    // redactTarget) — форма UI переоткрывается БЕЗ пароля, и сохранение без
    // повторного ввода не должно требовать его/стирать сохранённый. Если тело
    // пришло без пароля (пусто/не строка) И провайдер НЕ меняется И у цели уже
    // есть сохранённый пароль — подставляем его ДО валидации (иначе
    // validateLogSourceConfig потребует password заново для grafana-loki).
    // Смена провайдера ИЛИ явно переданный новый пароль — используем новое
    // значение как есть, старый пароль НЕ переносится.
    const existingLogSource = targets[idx]!.logSource;
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const bodyProvider =
      typeof rawBody.provider === "string" ? rawBody.provider : undefined;
    const bodyPasswordEmpty =
      typeof rawBody.password !== "string" || rawBody.password.trim() === "";
    const existingPassword = existingLogSource?.passwordEnc
      ? deps.vault?.openOpaqueSecret(existingLogSource.passwordEnc)
      : existingLogSource?.password;
    const mergedBody =
      bodyPasswordEmpty &&
      existingPassword !== undefined &&
      existingLogSource?.provider === bodyProvider
        ? { ...rawBody, password: existingPassword }
        : rawBody;
    const parsed = validateLogSourceConfig(mergedBody);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    // `password` exists only in this request-local validated object. New
    // application writes are sealed before Mongo; legacy unit-only routes
    // without a Vault keep historical plaintext behavior for compatibility.
    const { password, ...withoutPassword } = parsed.config;
    const storedLogSource =
      password !== undefined && deps.vault
        ? {
            ...withoutPassword,
            passwordEnc: deps.vault.sealOpaqueSecret(password),
          }
        : parsed.config;
    targets[idx] = { ...targets[idx]!, logSource: storedLogSource };
    await deps.store.projects.updateOne({ _id }, { $set: { targets } });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({
      project: redactProject(updated),
      target: redactTarget(targets[idx]),
    });
  });

  // Удаление конфига — цель возвращается к фолбэку на process-env
  // (см. resolveLogSource.ts), а не к какому-то дефолтному провайдеру.
  r.delete("/projects/:id/targets/:targetId/log-source", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const targets = [...(project.targets ?? [])];
    const idx = targets.findIndex((t) => t.id === req.params.targetId);
    if (idx === -1) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    const { logSource: _drop, ...rest } = targets[idx]!;
    targets[idx] = rest as TargetProfile;
    await deps.store.projects.updateOne({ _id }, { $set: { targets } });
    const updated = await deps.store.projects.findOne({ _id });
    res.json({
      project: redactProject(updated),
      target: redactTarget(targets[idx]),
    });
  });

  r.post("/projects/:id/targets/:targetId/activate", async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: "невалидный id" });
      return;
    }
    const _id = new ObjectId(req.params.id);
    const project = await deps.store.projects.findOne({ _id });
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const target = (project.targets ?? []).find(
      (t) => t.id === req.params.targetId,
    );
    if (!target) {
      res.status(404).json({ error: "target not found" });
      return;
    }
    await deps.store.projects.updateOne(
      { _id },
      { $set: { activeTargetId: target.id } },
    );
    const updated = await deps.store.projects.findOne({ _id });
    res.json({ project: redactProject(updated) });
  });

  return r;
}

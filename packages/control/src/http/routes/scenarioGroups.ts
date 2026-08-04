import { Router } from "express";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Store } from "../../store/mongo.js";
import type { Runner } from "../../runner/runner.js";
import type {
  OverrideConfig,
  RunBrowserState,
  ScenarioGroupDoc,
  VaultRole,
} from "../../store/types.js";
import {
  activeProjectListFilter,
  activeProjectStamp,
} from "../../store/projects.js";

/**
 * Фильтр «набор `name` в СКОУПЕ активного проекта» — используется дуп-чеком
 * create и резолвом PUT/DELETE/overrides/run (см. код-ревью FIX4): раньше эти
 * ручки искали набор по одному `name` без скоупа, что при глобально-уникальном
 * индексе было безопасно, но с переходом на compound-уникальность
 * `(name, projectId)` могло бы резолвить/задеть ЧУЖОЙ набор с тем же именем
 * из другого проекта. Скоуп — тот же, что и у `GET /groups`
 * ({@link activeProjectListFilter}): доки без `projectId` (старые данные)
 * видны/редактируемы под ДЕФОЛТНЫМ проектом (обратная совместимость).
 *
 * @param store Store.
 * @param name  Слаг набора (`ScenarioGroupDoc.name`).
 */
async function scopedGroupFilter(
  store: Store,
  name: string,
): Promise<Record<string, unknown>> {
  return { name, ...(await activeProjectListFilter(store)) };
}

/** Слаг набора: латиница/цифры/дефис. */
const SLUG_RE = /^[a-z0-9-]+$/;

/** Допустимые роли аккаунтов (валидация defaults/override.role). */
const VAULT_ROLES = ["user", "admin"] as const;

/** Допустимые строковые пресеты профиля сети (см. RunNetworkProfile). */
const NETWORK_PRESETS = ["offline", "slow-3g", "fast-3g"] as const;

/**
 * Известные ключи `timeouts` (совпадают с категориями QA_TIMEOUT_* из
 * packages/e2e/src/config.ts) — заготовка на будущее, см. OverrideConfig.timeouts.
 */
const TIMEOUT_KEYS = [
  "test",
  "action",
  "navigation",
  "expect",
  "element",
  "chatReply",
  "download",
] as const;

/**
 * Читает id сценариев из catalog.json (тот же файл, что читает GET /catalog) —
 * для валидации `scenarioIds` при создании/правке набора. Ошибку чтения не
 * бросаем наверх (пустой каталог означает, что валидными останутся только
 * `custom.*` id — не блокируем CRUD набора из-за временной недоступности файла).
 *
 * @param catalogPath Путь к catalog.json.
 * @returns Множество id встроенных сценариев.
 */
async function readCatalogIds(catalogPath: string): Promise<Set<string>> {
  try {
    const raw = JSON.parse(await readFile(resolve(catalogPath), "utf8")) as {
      scenarios?: { id: string }[];
    };
    return new Set((raw.scenarios ?? []).map((s) => s.id));
  } catch {
    return new Set();
  }
}

/**
 * Валидирует `scenarioIds` тела запроса: непустой массив строк, каждая —
 * либо кастомный сценарий (`custom.*`), либо существующий id из catalog.json.
 *
 * @param ids Сырое значение поля `scenarioIds` из тела запроса.
 * @param catalogIds Множество id встроенных сценариев (см. {@link readCatalogIds}).
 * @returns Текст ошибки или null, если валидно.
 */
function validateScenarioIds(
  ids: unknown,
  catalogIds: ReadonlySet<string>,
): string | null {
  if (!Array.isArray(ids) || ids.length === 0) {
    return "scenarioIds должен быть непустым массивом";
  }
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") {
      return "scenarioIds должен содержать только непустые строки";
    }
    if (!id.startsWith("custom.") && !catalogIds.has(id)) {
      return `сценарий "${id}" не найден в каталоге`;
    }
  }
  return null;
}

/**
 * Валидирует профиль сети override (см. `RunNetworkProfile`): пресет-строка
 * из {@link NETWORK_PRESETS} либо объект `{downloadKbps,uploadKbps,latencyMs}`
 * с положительными числами.
 *
 * Экспортируется: тот же валидатор переиспользует
 * `http/routes/browserProfiles.ts` (задача #31, поле `network` профиля
 * браузера — та же форма `RunNetworkProfile`), чтобы не дублировать правило.
 *
 * @param value Сырое значение `network` из тела запроса.
 * @returns Текст ошибки или null, если валидно.
 */
export function validateNetwork(value: unknown): string | null {
  if (typeof value === "string") {
    if (!(NETWORK_PRESETS as readonly string[]).includes(value)) {
      return `network должен быть одним из ${NETWORK_PRESETS.join(", ")} либо объектом {downloadKbps,uploadKbps,latencyMs}`;
    }
    return null;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    for (const k of ["downloadKbps", "uploadKbps", "latencyMs"] as const) {
      const v = o[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        return `network.${k} должен быть положительным числом`;
      }
    }
    return null;
  }
  return "network должен быть строкой-пресетом или объектом {downloadKbps,uploadKbps,latencyMs}";
}

/**
 * Валидирует `timeouts` override: объект с положительными числами по
 * известным ключам (см. {@link TIMEOUT_KEYS}). Заготовка — см.
 * `OverrideConfig.timeouts`, сейчас не прокидывается в исполнение.
 *
 * @param value Сырое значение `timeouts` из тела запроса.
 * @returns Текст ошибки или null, если валидно.
 */
function validateTimeouts(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "timeouts должен быть объектом";
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!(TIMEOUT_KEYS as readonly string[]).includes(k)) {
      return `timeouts.${k} — неизвестный ключ (ожидались: ${TIMEOUT_KEYS.join(", ")})`;
    }
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      return `timeouts.${k} должен быть положительным числом`;
    }
  }
  return null;
}

/** Поля, допустимые в одной записи override (см. {@link OverrideConfig}). */
const OVERRIDE_FIELDS = [
  "env",
  "platforms",
  "accountId",
  "role",
  "sessionName",
  "network",
  "timeouts",
] as const;

/**
 * Валидирует одну запись `overrides[scenarioId]` (см. {@link OverrideConfig}).
 * Каждое поле — переопределение НА КОНКРЕТНЫЙ сценарий, не заданное наследует
 * дефолт запуска (тело `POST /groups/:name/run`).
 *
 * @param scenarioId Id сценария (для текста ошибки).
 * @param raw Сырое значение записи из тела запроса.
 * @returns Текст ошибки или null, если валидно.
 */
function validateOverrideConfig(scenarioId: string, raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return `overrides["${scenarioId}"] должен быть объектом`;
  }
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!(OVERRIDE_FIELDS as readonly string[]).includes(k)) {
      return `overrides["${scenarioId}"]: неизвестное поле "${k}"`;
    }
  }
  if (o.env !== undefined && (typeof o.env !== "string" || o.env.trim() === "")) {
    return `overrides["${scenarioId}"].env должен быть непустой строкой`;
  }
  if (o.platforms !== undefined && typeof o.platforms !== "string") {
    return `overrides["${scenarioId}"].platforms должен быть строкой`;
  }
  if (
    o.accountId !== undefined &&
    (typeof o.accountId !== "string" || o.accountId.trim() === "")
  ) {
    return `overrides["${scenarioId}"].accountId должен быть непустой строкой`;
  }
  if (
    o.role !== undefined &&
    !(VAULT_ROLES as readonly string[]).includes(o.role as string)
  ) {
    return `overrides["${scenarioId}"].role должен быть user|admin`;
  }
  if (o.sessionName !== undefined && typeof o.sessionName !== "string") {
    return `overrides["${scenarioId}"].sessionName должен быть строкой`;
  }
  if (o.network !== undefined) {
    const err = validateNetwork(o.network);
    if (err) return `overrides["${scenarioId}"].${err}`;
  }
  if (o.timeouts !== undefined) {
    const err = validateTimeouts(o.timeouts);
    if (err) return `overrides["${scenarioId}"].${err}`;
  }
  return null;
}

/**
 * Валидирует всю карту overrides тела `PUT /groups/:name/overrides`: ключи —
 * ТОЛЬКО существующие в наборе id сценариев, значения — см.
 * {@link validateOverrideConfig}.
 *
 * @param raw Сырое значение `overrides` из тела запроса.
 * @param scenarioIds Id сценариев набора (актуальный `scenarioIds` документа).
 * @returns Текст ошибки или null, если валидно.
 */
function validateOverridesMap(
  raw: unknown,
  scenarioIds: readonly string[],
): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return "overrides должен быть объектом";
  }
  for (const [scenarioId, cfg] of Object.entries(raw as Record<string, unknown>)) {
    if (!scenarioIds.includes(scenarioId)) {
      return `overrides ссылается на сценарий "${scenarioId}", которого нет в наборе`;
    }
    const err = validateOverrideConfig(scenarioId, cfg);
    if (err) return err;
  }
  return null;
}

// ── Fan-out запуска набора ──────────────────────────────────────────────────

/** Дефолты запуска (тело `POST /groups/:name/run`) — база эффективного конфига. */
export interface RunFanOutDefaults {
  env: string;
  platforms?: string;
  accountId?: string;
  role?: VaultRole;
  sessionName?: string;
  browserState?: RunBrowserState;
}

/**
 * Эффективный (per-сценарий) конфиг запуска — то, что определяет, можно ли
 * два сценария поставить в ОДИН Playwright-прогон (один storageState/одна
 * эмуляция сети/один процесс с одним набором QA_TIMEOUT_* на процесс). `timeouts`
 * УЧАСТВУЕТ в группировке (см. код-ревью #32 — таймауты читаются e2e из
 * process-level env, поэтому разные таймауты физически не смешать в одном
 * прогоне): сценарии с различающимся `timeouts` разносятся fan-out'ом по
 * разным прогонам, как и `env`/`accountId`/`role`/`sessionName`/`network`.
 */
export interface EffectiveScenarioConfig {
  env: string;
  platforms: string;
  accountId?: string;
  role?: VaultRole;
  sessionName?: string;
  network?: RunBrowserState["network"];
  timeouts?: OverrideConfig["timeouts"];
}

/**
 * Резолвит эффективный конфиг ОДНОГО сценария: override (если задан для
 * этого id) поверх дефолтов запуска, поле за полем.
 *
 * @param scenarioId Id сценария набора.
 * @param defaults Дефолты запуска (тело запроса).
 * @param overrides Карта overrides набора (ScenarioGroupDoc.overrides).
 * @returns Эффективный конфиг сценария.
 */
function effectiveScenarioConfig(
  scenarioId: string,
  defaults: RunFanOutDefaults,
  overrides?: Record<string, OverrideConfig>,
): EffectiveScenarioConfig {
  const ov = overrides?.[scenarioId];
  return {
    env: ov?.env ?? defaults.env,
    platforms: ov?.platforms ?? defaults.platforms ?? "",
    accountId: ov?.accountId ?? defaults.accountId,
    role: ov?.role ?? defaults.role,
    sessionName: ov?.sessionName ?? defaults.sessionName,
    network: ov?.network ?? defaults.browserState?.network,
    // Дефолтов запуска для timeouts нет (нет соответствующего поля тела
    // запроса) — только per-сценарий override; не задан ⇒ undefined ⇒ ниже
    // в timeoutsKey/timeoutsEnv не даёт QA_TIMEOUT_* (прежнее поведение).
    timeouts: ov?.timeouts,
  };
}

/**
 * Каноническая сериализация `timeouts` в СТАБИЛЬНОМ порядке ключей (см.
 * {@link TIMEOUT_KEYS}) — не зависит от порядка ключей во входном объекте,
 * иначе конфиги, равные по смыслу (те же значения, другой порядок ключей в
 * JSON тела запроса), считались бы разными для fan-out группировки.
 */
function timeoutsKey(t: OverrideConfig["timeouts"] | undefined): string {
  if (!t) return "";
  return TIMEOUT_KEYS.map((k) => `${k}=${t[k] ?? ""}`).join(",");
}

/** Ключ группировки fan-out — стабильная сериализация эффективного конфига. */
function configKey(c: EffectiveScenarioConfig): string {
  return JSON.stringify([
    c.env,
    c.platforms,
    c.accountId ?? "",
    c.role ?? "",
    c.sessionName ?? "",
    c.network ?? null,
    timeoutsKey(c.timeouts),
  ]);
}

/** Одна группа fan-out плана: сценарии с ОДИНАКОВЫМ эффективным конфигом. */
export interface FanOutGroup {
  config: EffectiveScenarioConfig;
  scenarios: string[];
}

/**
 * Строит план fan-out: группирует id сценариев набора по эффективному
 * конфигу (см. {@link EffectiveScenarioConfig}) и возвращает по ОДНОЙ группе
 * на каждый различающийся конфиг, в порядке первого появления сценария в
 * наборе. Если overrides нет вовсе (или ни один сценарий не переопределяет ни
 * одно из группирующих полей) — возвращает РОВНО одну группу со всеми
 * сценариями (текущее простое поведение «весь набор под одним аккаунтом»).
 *
 * @param scenarioIds Id сценариев набора (в порядке набора).
 * @param defaults Дефолты запуска (тело запроса).
 * @param overrides Карта overrides набора (ScenarioGroupDoc.overrides).
 * @returns Группы для постановки прогонов (каждая — конфиг + свои scenarios).
 */
export function buildFanOutPlan(
  scenarioIds: readonly string[],
  defaults: RunFanOutDefaults,
  overrides?: Record<string, OverrideConfig>,
): FanOutGroup[] {
  const order: string[] = [];
  const groups = new Map<string, FanOutGroup>();
  for (const id of scenarioIds) {
    const config = effectiveScenarioConfig(id, defaults, overrides);
    const key = configKey(config);
    let group = groups.get(key);
    if (!group) {
      group = { config, scenarios: [] };
      groups.set(key, group);
      order.push(key);
    }
    group.scenarios.push(id);
  }
  return order.map((key) => groups.get(key)!);
}

/**
 * CRUD именованных запускаемых наборов сценариев («Мои наборы») + per-сценарий
 * overrides конфига + fan-out запуск набора.
 *
 * В отличие от `catalogGroupsRouter` (папки для раскладки СВОИХ тестов по
 * каталогу), это плоский список id сценариев для запуска одной кнопкой —
 * панель шлёт его напрямую в `POST /runs` как `scenarios[]` (простой режим —
 * ВЕСЬ набор под одним аккаунтом, не меняется) либо использует
 * `POST /groups/:name/run` для fan-out с учётом overrides (см. buildFanOutPlan).
 *
 * @param deps store + раннер (для fan-out) + путь к catalog.json (для
 *   валидации scenarioIds).
 * @returns Router с ручками /groups*.
 */
export function scenarioGroupsRouter(deps: {
  store: Store;
  runner: Runner;
  catalogPath: string;
}): Router {
  const r = Router();

  r.get("/groups", async (_req, res) => {
    // Скоуп по активному проекту (наборы без projectId — старые данные — видны
    // под ДЕФОЛТНЫМ проектом, см. store/projects.ts).
    const scopeFilter = await activeProjectListFilter(deps.store);
    const groups = await deps.store.scenarioGroups
      .find(scopeFilter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ groups });
  });

  r.post("/groups", async (req, res) => {
    const { name, title, scenarioIds } = req.body as {
      name?: string;
      title?: string;
      scenarioIds?: unknown;
    };
    const trimmedName = typeof name === "string" ? name.trim() : "";
    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    if (!SLUG_RE.test(trimmedName)) {
      res
        .status(400)
        .json({ error: "name должен быть слагом вида [a-z0-9-]+" });
      return;
    }
    if (trimmedTitle === "") {
      res.status(400).json({ error: "title обязателен" });
      return;
    }
    const catalogIds = await readCatalogIds(deps.catalogPath);
    const idsError = validateScenarioIds(scenarioIds, catalogIds);
    if (idsError) {
      res.status(400).json({ error: idsError });
      return;
    }
    // Дуп-чек — В СКОУПЕ активного проекта (см. код-ревью FIX4): имя уникально
    // теперь ТОЛЬКО в рамках проекта (compound-индекс name+projectId, см.
    // mongo.ts), поэтому набор с тем же name в ДРУГОМ проекте — не конфликт.
    if (
      await deps.store.scenarioGroups.findOne(
        await scopedGroupFilter(deps.store, trimmedName),
      )
    ) {
      res.status(409).json({ error: "набор с таким name уже существует" });
      return;
    }
    const now = new Date();
    const doc: ScenarioGroupDoc = {
      name: trimmedName,
      title: trimmedTitle,
      scenarioIds: scenarioIds as string[],
      createdAt: now,
      updatedAt: now,
      ...(await activeProjectStamp(deps.store)),
    };
    const result = await deps.store.scenarioGroups.insertOne(doc);
    doc._id = result.insertedId;
    res.status(201).json({ group: doc });
  });

  r.put("/groups/:name", async (req, res) => {
    // Резолв набора — В СКОУПЕ активного проекта (см. код-ревью FIX4): имя
    // больше не глобально-уникально, поэтому нельзя резолвить/апдейтить набор
    // по одному только name — можно задеть одноимённый набор ЧУЖОГО проекта.
    const scoped = await scopedGroupFilter(deps.store, req.params.name);
    const existing = await deps.store.scenarioGroups.findOne(scoped);
    if (!existing) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    const { title, scenarioIds } = req.body as {
      title?: string;
      scenarioIds?: unknown;
    };
    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    if (trimmedTitle === "") {
      res.status(400).json({ error: "title обязателен" });
      return;
    }
    const catalogIds = await readCatalogIds(deps.catalogPath);
    const idsError = validateScenarioIds(scenarioIds, catalogIds);
    if (idsError) {
      res.status(400).json({ error: idsError });
      return;
    }
    await deps.store.scenarioGroups.updateOne(scoped, {
      $set: {
        title: trimmedTitle,
        scenarioIds: scenarioIds as string[],
        updatedAt: new Date(),
      },
    });
    const updated = await deps.store.scenarioGroups.findOne(scoped);
    res.json({ group: updated });
  });

  r.delete("/groups/:name", async (req, res) => {
    // Удаление — В СКОУПЕ активного проекта (см. код-ревью FIX4): иначе
    // DELETE мог бы задеть одноимённый набор ЧУЖОГО проекта.
    const scoped = await scopedGroupFilter(deps.store, req.params.name);
    const result = await deps.store.scenarioGroups.deleteOne(scoped);
    res
      .status(result.deletedCount > 0 ? 200 : 404)
      .json({ ok: result.deletedCount > 0 });
  });

  // ── Per-сценарий overrides конфига набора ──────────────────────────────────
  // Отдельная ручка (не расширение основного PUT /groups/:name) — чтобы правка
  // title/scenarioIds и правка overrides были независимыми операциями и не
  // рисковали задеть уже отлаженный основной PUT.
  r.put("/groups/:name/overrides", async (req, res) => {
    // Резолв — В СКОУПЕ активного проекта (см. код-ревью FIX4), см. PUT /groups/:name.
    const scoped = await scopedGroupFilter(deps.store, req.params.name);
    const existing = await deps.store.scenarioGroups.findOne(scoped);
    if (!existing) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    const { overrides } = req.body as { overrides?: unknown };
    if (overrides === undefined) {
      res.status(400).json({
        error: "overrides обязателен (пустой объект {} — очистить все)",
      });
      return;
    }
    const err = validateOverridesMap(overrides, existing.scenarioIds);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    await deps.store.scenarioGroups.updateOne(scoped, {
      $set: {
        overrides: overrides as Record<string, OverrideConfig>,
        updatedAt: new Date(),
      },
    });
    const updated = await deps.store.scenarioGroups.findOne(scoped);
    res.json({ group: updated });
  });

  // ── Fan-out запуск набора ───────────────────────────────────────────────────
  // Группирует сценарии набора по эффективному конфигу (env+accountId+role+
  // sessionName+network+timeouts — см. buildFanOutPlan) и ставит ОДИН прогон
  // на каждую различную группу. Overrides нет вовсе ⇒ одна группа со всеми
  // сценариями, т.е. ровно текущее простое поведение — POST /runs со всем
  // набором НЕ ломаем и НЕ трогаем, это отдельная точка входа.
  r.post("/groups/:name/run", async (req, res) => {
    // Резолв — В СКОУПЕ активного проекта (см. код-ревью FIX4), см. PUT /groups/:name.
    const group = await deps.store.scenarioGroups.findOne(
      await scopedGroupFilter(deps.store, req.params.name),
    );
    if (!group) {
      res.status(404).json({ error: "group not found" });
      return;
    }
    const {
      env,
      platforms,
      accountId,
      role,
      sessionName,
      browserState,
      browserProfile,
      live,
      safetyMode,
      actor,
    } = req.body as {
      env?: string;
      platforms?: string;
      accountId?: string;
      /** Роль дефолтного аккаунта (маппится как accountRole в enqueue). */
      role?: string;
      sessionName?: string;
      browserState?: RunBrowserState;
      /**
       * Имя именованного профиля браузера (задача #31, см.
       * BrowserProfileDoc.name) — резолвится ОДИН РАЗ и передаётся В КАЖДЫЙ
       * прогон fan-out'а как база `browserState`; per-группа `network`
       * override (см. groupBrowserState ниже) — тот самый «явный
       * browserState», который побеждает поле-в-поле в Runner.enqueue.
       */
      browserProfile?: string;
      live?: boolean;
      safetyMode?: "safe" | "confirmed";
      actor?: string;
    };
    if (!env) {
      res.status(400).json({ error: "env обязателен" });
      return;
    }
    const defaults: RunFanOutDefaults = {
      env,
      ...(platforms !== undefined ? { platforms } : {}),
      ...(accountId ? { accountId } : {}),
      ...(role && (VAULT_ROLES as readonly string[]).includes(role)
        ? { role: role as VaultRole }
        : {}),
      ...(sessionName !== undefined ? { sessionName } : {}),
      ...(browserState ? { browserState } : {}),
    };
    const plan = buildFanOutPlan(group.scenarioIds, defaults, group.overrides);
    const runs: Array<{
      seq: number;
      scenarios: string[];
      config: EffectiveScenarioConfig;
    }> = [];
    for (const g of plan) {
      // browserState прогона: дефолтный browserState набора (viewport/ua/
      // локаль/clearCookies и т.п. — они НЕ переопределяются per-сценарий) +
      // network ИМЕННО этой группы (network — единственное override-поле
      // browserState, см. OverrideConfig).
      const groupBrowserState: RunBrowserState | undefined =
        browserState || g.config.network !== undefined
          ? {
              ...browserState,
              ...(g.config.network !== undefined
                ? { network: g.config.network }
                : {}),
            }
          : undefined;
      const run = await deps.runner.enqueue({
        env: g.config.env,
        ...(g.config.platforms ? { platforms: g.config.platforms } : {}),
        scenarios: g.scenarios,
        ...(g.config.accountId ? { accountId: g.config.accountId } : {}),
        ...(g.config.role ? { accountRole: g.config.role } : {}),
        ...(g.config.sessionName !== undefined
          ? { sessionName: g.config.sessionName }
          : {}),
        ...(groupBrowserState ? { browserState: groupBrowserState } : {}),
        ...(browserProfile ? { browserProfile } : {}),
        ...(g.config.timeouts ? { timeouts: g.config.timeouts } : {}),
        ...(typeof live === "boolean" ? { live } : {}),
        ...(safetyMode === "confirmed" ? { safetyMode: "confirmed" as const } : {}),
        trigger: { type: "api", actor },
      });
      runs.push({ seq: run.seq, scenarios: g.scenarios, config: g.config });
    }
    res.status(201).json({ runs });
  });

  return r;
}
